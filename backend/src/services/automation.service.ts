import { AutomationTemplateType, ConversationState, SocialAutomationTrigger } from '@prisma/client';
import { env } from '../config/env';
import { generateAiContent } from './ai.service';
import { getAiCredentials, getDecryptedToken } from './instagram/auth.service';
import { verifyFacebookPageLink } from './instagram/facebook-link.service';
import { isInstagramLoginTokenValue } from './instagram/instagram-login-capabilities';
import { graphPost } from '../utils/instagram-api';
import { ConflictError, InstagramApiError, NotFoundError, ValidationError } from '../utils/errors';
import { automationAiFailureReason, buildConversationHistory, conversationIntent, hasKeywordMatch, isAddressedToSomeoneElse, isTransientAiFailure, matchesEvent, mediaMessageAction, MEDIA_MESSAGE_REPLY, MEDIA_MESSAGE_TEXT, prefersConversation, validMessageWindow, withAiRetry } from './automation-logic';
import { accountScope, automationDb as prisma, automationPermissions, ownedAutomationAccount, permissionCapabilities, sendAutomationResponse, ThreadsAutomationError, type Platform, isPublicReplyPlatform, replyLimit } from './automation-platform';
import { conversationKey, withConversationLock } from './automation-lock';
import { truncateText } from '../utils/safe-text';

export type InstagramAutomationEvent = {
  accountIgId: string; platform?: Platform; eventKey: string; type: SocialAutomationTrigger;
  senderId?: string; senderUsername?: string; text?: string; mediaId?: string; commentId?: string;
  sourceMessageId?: string; timestamp?: number;
};
const permissionsCache = new Map<string, { expiresAt: number; grantedPermissions: string[]; permissionCheckError: string | null }>();
// One assistant per account and network. Looked up by the account scope rather than a unique key,
// so adding a network never needs a new unique index (db push refuses those without data-loss approval).
const findAgent = (accountId: string, platform: Platform) => prisma.instagramAgentSettings.findFirst({ where: accountScope(accountId, platform) });
type AgentReplyInput = { text: string; kind: 'PUBLIC' | 'DIRECT'; username?: string; postCaption?: string; history?: ReturnType<typeof buildConversationHistory> };
const generateAgentReply = async (userId: string, platform: Platform, agent: { tone: string; instructions: string; knowledgeBase: string }, input: AgentReplyInput) =>
  await generateAiContent({ mode: 'automation-reply', comment: input.text, context: {
    platform, conversationKind: input.kind, username: input.username || '', tone: agent.tone, instructions: agent.instructions,
    knowledgeBase: agent.knowledgeBase, postCaption: input.postCaption || '', history: input.history || [], maxReplyCharacters: replyLimit(platform),
  } }, await getAiCredentials(userId)) as { response: string; shouldEscalate: boolean; reason: string };
// What the post is about, so the assistant understands a short comment. Optional: the reply works without it.
const commentedPostCaption = async (accountId: string, mediaId?: string) => {
  if (!mediaId) return '';
  try {
    const { graphGet } = require('../utils/instagram-api') as typeof import('../utils/instagram-api');
    const media = await graphGet(`/${mediaId}`, await getDecryptedToken(accountId), { fields: 'caption' });
    return typeof media?.caption === 'string' ? truncateText(media.caption, 1500) : '';
  } catch { return ''; }
};
// Shows what the assistant would answer. Nothing is sent or stored.
export const previewAgentReply = async (userId: string, data: { accountId: string; platform?: Platform; text: string; kind: 'PUBLIC' | 'DIRECT'; postCaption?: string }) => {
  const platform = data.platform || 'INSTAGRAM';
  await ownedAutomationAccount(userId, data.accountId, platform);
  const agent = await findAgent(data.accountId, platform);
  if (!agent) throw new ValidationError('Configure o agente antes de testar.');
  return generateAgentReply(userId, platform, agent, data);
};
const diagnostic = (error: unknown) => error instanceof ValidationError || error instanceof NotFoundError || error instanceof ConflictError || error instanceof ThreadsAutomationError
  ? truncateText(error.message, 500) : 'Não foi possível concluir a operação com o provedor. Confira a conexão; não repetimos envios de resultado incerto.';

// A 4xx with a Meta error code means Meta refused the request: nothing was sent.
const privateReplyRejection = (error: unknown) => {
  if (!(error instanceof InstagramApiError) || error.statusCode < 400 || error.statusCode >= 500 || error.metaCode === undefined) return null;
  if (error.metaCode === 200 && /disabled access to Instagram Direct/i.test(error.metaMessage || '')) {
    return 'A conta do Instagram está com o acesso de ferramentas externas às mensagens desligado. No app do Instagram: Configurações > Mensagens e respostas ao story > Controles de mensagens > Ferramentas conectadas > ative "Permitir acesso às mensagens". Depois reenvie o Direct.';
  }
  return truncateText(`A Meta recusou o Direct${error.metaMessage ? `: ${error.metaMessage}` : '.'}`, 500);
};
const STALE_PRIVATE_REPLY_CLAIM_MS = 10 * 60_000;
// One private reply per comment. The claim row (unique per comment) is taken before calling Meta, so two
// attempts never race. A refusal releases it as REJECTED; a resend may also take over a SENDING claim left
// by a failed attempt more than 10 minutes ago (Meta itself accepts only one private reply per comment).
async function sendPrivateCommentReply(account: { id: string; pageId?: string; igUserId?: string | null }, commentId: string, text: string, assertLease: () => Promise<void>, resend = false) {
  // Same sender as a regular Direct: Instagram Login sends as the professional account (graph.instagram.com);
  // Facebook Login sends through the verified linked Page. The IG id with a Page token is refused by Meta (#200).
  const token = await getDecryptedToken(account.id);
  let sender: string;
  if (isInstagramLoginTokenValue(token)) {
    if (!account.igUserId) throw new ValidationError('Conta do Instagram sem identificador. Reconecte a conta.');
    sender = account.igUserId;
  } else {
    if (!account.pageId) throw new ValidationError('A conta não tem Página do Facebook vinculada para enviar o Direct.');
    sender = (await verifyFacebookPageLink(account.pageId, account.igUserId || '', token)).id;
  }
  const where = { accountId_commentId: { accountId: account.id, commentId } };
  try {
    await prisma.privateReplyClaim.create({ data: { accountId: account.id, commentId, status: 'SENDING' } });
  } catch (error) {
    if ((error as { code?: string })?.code !== 'P2002') throw error;
    const taken = resend ? await prisma.privateReplyClaim.updateMany({ where: { accountId: account.id, commentId, OR: [{ status: 'REJECTED' },
      { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - STALE_PRIVATE_REPLY_CLAIM_MS) } }] }, data: { status: 'SENDING' } }) : { count: 0 };
    if (taken.count !== 1) throw new ConflictError('Já houve uma tentativa de Direct para este comentário. Confira o Direct antes de reenviar.');
  }
  await assertLease();
  let result;
  try {
    result = await graphPost(`/${sender}/messages`, token, { recipient: { comment_id: commentId }, message: { text } });
  } catch (error) {
    const rejection = privateReplyRejection(error);
    if (rejection) { await prisma.privateReplyClaim.update({ where, data: { status: 'REJECTED' } }); throw new ValidationError(rejection); }
    throw error;
  }
  if (!result.message_id && !result.id) throw new ValidationError('A Meta não confirmou o envio privado. Confira a conversa antes de tentar novamente.');
  await prisma.privateReplyClaim.update({ where, data: { status: 'SENT' } });
  return String(result.message_id || result.id);
}

export const getAutomationStatus = async (userId: string, accountId: string, refreshPermissions = false, platform: Platform = 'INSTAGRAM') => {
  const account = await ownedAutomationAccount(userId, accountId, platform);
  const cacheKey = `${platform}:${userId}:${accountId}`;
  let result = permissionsCache.get(cacheKey);
  if (refreshPermissions || !result || result.expiresAt < Date.now()) {
    let grantedPermissions: string[] = [], permissionCheckError: string | null = null;
    try { grantedPermissions = await automationPermissions(account); }
    catch (error) { permissionCheckError = diagnostic(error); }
    result = { grantedPermissions, permissionCheckError, expiresAt: Date.now() + 60_000 };
    permissionsCache.set(cacheKey, result);
  }
  const scope = accountScope(accountId, platform);
  const [lastEvent, lastReply, threads] = await Promise.all([
    prisma.automationExecution.findFirst({ where: scope, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    prisma.automationExecution.findFirst({ where: { ...scope, OR: [{ publicReplySent: true }, { privateReplySent: true }] }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
    platform === 'THREADS' ? prisma.threadsAccount.findUnique({ where: { id: accountId }, select: { automationSyncAt: true, automationSyncError: true } })
      : platform === 'X' ? prisma.xAccount.findUnique({ where: { id: accountId }, select: { automationSyncAt: true, automationSyncError: true } })
      : platform === 'YOUTUBE' ? prisma.youTubeAccount.findUnique({ where: { id: accountId }, select: { automationSyncAt: true, automationSyncError: true } }) : null,
  ]);
  return { platform, webhookConfigured: isPublicReplyPlatform(platform) || Boolean(env.WEBHOOK_VERIFY_TOKEN && (env.FB_APP_SECRET || env.INSTAGRAM_APP_SECRET)),
    callbackUrl: `${env.BACKEND_URL.replace(/\/$/, '')}/api/webhooks/${platform === 'FACEBOOK' ? 'facebook' : 'instagram'}`,
    grantedPermissions: result.grantedPermissions, permissionCheckError: result.permissionCheckError,
    ...permissionCapabilities(platform, result.grantedPermissions),
    activity: { lastEventProcessedAt: lastEvent?.createdAt ?? null, lastReplyAcceptedAt: lastReply?.updatedAt ?? null },
    collectionMode: isPublicReplyPlatform(platform) ? 'POLLING' : 'WEBHOOK',
    lastSyncAt: threads?.automationSyncAt ?? null, syncError: threads?.automationSyncError ?? null,
  };
};

export const getAutomationWorkspace = async (userId: string, accountId: string, platform: Platform = 'INSTAGRAM') => {
  await ownedAutomationAccount(userId, accountId, platform);
  const scope = accountScope(accountId, platform);
  const [automations, templates, agent, executions, conversations, status] = await Promise.all([
    prisma.socialAutomation.findMany({ where: { ...scope, userId }, orderBy: { createdAt: 'desc' } }),
    prisma.automationTemplate.findMany({ where: { ...scope, userId }, orderBy: { updatedAt: 'desc' } }),
    findAgent(accountId, platform),
    prisma.automationExecution.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.automationConversation.findMany({ where: { ...scope, userId }, orderBy: { updatedAt: 'desc' }, take: 100,
      select: { id: true, senderId: true, senderUsername: true, kind: true, state: true, stateReason: true, lastInboundAt: true, updatedAt: true,
        executions: { orderBy: { createdAt: 'desc' }, take: 1, select: { eventText: true, responseText: true, status: true } } } }),
    getAutomationStatus(userId, accountId, false, platform),
  ]);
  return { automations, templates, agent, executions, conversations, status };
};

type RuleInput = { accountId: string; platform?: Platform; name: string; trigger: SocialAutomationTrigger; keywords: string[];
  replyMode: 'TEMPLATE' | 'AI'; publicCommentReply?: string | null; privateCommentReply?: string | null; directMessageReply?: string | null;
  continueConversation?: boolean; enabled?: boolean };
function validateRule(data: RuleInput) {
  const platform = data.platform || 'INSTAGRAM';
  if (data.trigger.endsWith('_KEYWORD') && !data.keywords.some(keyword => keyword.trim())) throw new ValidationError('Adicione ao menos uma palavra-chave.');
  if (isPublicReplyPlatform(platform) && (!data.trigger.startsWith('COMMENT_') || data.privateCommentReply || data.directMessageReply)) throw new ValidationError(`No ${platform === 'X' ? 'X' : 'Threads'}, use somente respostas públicas.`);
  if (platform === 'FACEBOOK' && !data.trigger.startsWith('MESSAGE_')) throw new ValidationError('No Facebook, use mensagens recebidas pelo Messenger da Página.');
  if (data.continueConversation && (data.replyMode !== 'AI' || !data.trigger.startsWith('MESSAGE_'))) throw new ValidationError('A continuidade é exclusiva de conversas privadas por IA.');
  const limit = replyLimit(platform);
  if ([data.publicCommentReply, data.privateCommentReply, data.directMessageReply].some(text => text && [...text].length > limit)) throw new ValidationError(`Use respostas com até ${limit} caracteres.`);
  if (data.replyMode === 'TEMPLATE' && !(data.trigger.startsWith('COMMENT_') ? data.publicCommentReply?.trim() || data.privateCommentReply?.trim() : data.directMessageReply?.trim())) throw new ValidationError('Escreva uma resposta para esta regra.');
}
export const createAutomation = async (userId: string, data: RuleInput) => {
  const platform = data.platform || 'INSTAGRAM';
  await ownedAutomationAccount(userId, data.accountId, platform);
  validateRule(data);
  const { accountId, ...values } = data;
  return prisma.socialAutomation.create({ data: { ...values, ...accountScope(accountId, platform), userId, enabled: false, enabledAt: null } });
};
export const updateAutomation = async (userId: string, id: string, data: RuleInput) => {
  const platform = data.platform || 'INSTAGRAM';
  await ownedAutomationAccount(userId, data.accountId, platform);
  const scope = accountScope(data.accountId, platform);
  const current = await prisma.socialAutomation.findFirst({ where: { id, ...scope, userId } });
  if (!current) throw new NotFoundError('Automação não encontrada.');
  validateRule(data);
  if (data.enabled) {
    const status = await getAutomationStatus(userId, data.accountId, true, platform);
    if (data.trigger.startsWith('COMMENT_') ? !status.canAutomateComments : !status.canAutomateMessages) throw new ValidationError('A Meta ainda não concedeu as permissões necessárias para este tipo de resposta.');
    if (data.replyMode === 'AI') {
      const agent = await findAgent(data.accountId, platform);
      if (!agent?.enabled) throw new ValidationError('Configure e ative o agente antes desta regra.');
    }
  }
  return prisma.socialAutomation.update({ where: { id }, data: { name: data.name, trigger: data.trigger, keywords: data.keywords, replyMode: data.replyMode,
    publicCommentReply: data.publicCommentReply || null, privateCommentReply: data.privateCommentReply || null, directMessageReply: data.directMessageReply || null,
    continueConversation: data.continueConversation ?? current.continueConversation, enabled: data.enabled ?? false,
    enabledAt: data.enabled && !current.enabled ? new Date() : current.enabledAt } });
};
export const deleteAutomation = async (userId: string, accountId: string, id: string, platform: Platform = 'INSTAGRAM') => {
  await ownedAutomationAccount(userId, accountId, platform);
  const current = await prisma.socialAutomation.findFirst({ where: { id, userId, ...accountScope(accountId, platform) } });
  if (!current) throw new NotFoundError('Automação não encontrada.');
  await prisma.socialAutomation.delete({ where: { id } });
};
export const saveAutomationTemplate = async (userId: string, data: { accountId: string; platform?: Platform; name: string; type: AutomationTemplateType; content: string }) => {
  const platform = data.platform || 'INSTAGRAM';
  await ownedAutomationAccount(userId, data.accountId, platform);
  if (isPublicReplyPlatform(platform) && (data.type !== 'PUBLIC_COMMENT' || [...data.content].length > replyLimit(platform))) throw new ValidationError(`${platform === 'X' ? 'X' : 'Threads'}: somente resposta pública de até ${replyLimit(platform)} caracteres.`);
  if (platform === 'FACEBOOK' && data.type !== 'DIRECT_MESSAGE') throw new ValidationError('Facebook: use resposta para o Messenger.');
  return prisma.automationTemplate.create({ data: { name: data.name, type: data.type, content: data.content, userId, ...accountScope(data.accountId, platform) } });
};
export const deleteAutomationTemplate = async (userId: string, accountId: string, id: string, platform: Platform = 'INSTAGRAM') => {
  await ownedAutomationAccount(userId, accountId, platform);
  const current = await prisma.automationTemplate.findFirst({ where: { id, userId, ...accountScope(accountId, platform) } });
  if (!current) throw new NotFoundError('Modelo não encontrado.');
  await prisma.automationTemplate.delete({ where: { id } });
};
export const saveAgentSettings = async (userId: string, data: { accountId: string; platform?: Platform; enabled: boolean; autoSend: boolean; tone: string; instructions: string; knowledgeBase: string; fallback: string; memoryDays?: number; maxRepliesPerHour?: number }) => {
  const platform = data.platform || 'INSTAGRAM';
  await ownedAutomationAccount(userId, data.accountId, platform);
  if (data.autoSend && !data.enabled) throw new ValidationError('Ative o agente antes de habilitar o envio automático.');
  const { accountId, platform: ignored, ...values } = data;
  const existing = await findAgent(accountId, platform);
  return existing
    ? prisma.instagramAgentSettings.update({ where: { id: existing.id }, data: values })
    : prisma.instagramAgentSettings.create({ data: { ...values, userId, ...accountScope(accountId, platform) } });
};

export async function getAutomationConversation(userId: string, accountId: string, id: string, platform: Platform = 'INSTAGRAM') {
  await ownedAutomationAccount(userId, accountId, platform);
  const conversation = await prisma.automationConversation.findFirst({ where: { id, userId, ...accountScope(accountId, platform) },
    include: { executions: { orderBy: { createdAt: 'desc' }, take: 100 } } });
  if (!conversation) throw new NotFoundError('Conversa não encontrada.');
  return conversation;
}
export async function setConversationState(userId: string, accountId: string, id: string, state: ConversationState, platform: Platform = 'INSTAGRAM', consentConfirmed = false) {
  const conversation = await getAutomationConversation(userId, accountId, id, platform);
  // Pausing must not wait for a model request. The sender rechecks this state
  // immediately before contacting Meta; an already accepted send cannot be undone.
  if (state !== 'BOT') {
    const changed = await prisma.automationConversation.updateMany({ where: { id, ...(state !== 'STOPPED' && !consentConfirmed ? { state: { not: 'STOPPED' as const } } : {}) },
      data: { state, stateReason: 'Pausado pelo responsável da conta.', ...(state === 'STOPPED' ? { continuationRuleId: null } : {}) } });
    if (!changed.count) throw new ValidationError('A pessoa pediu para parar. Confirme a nova autorização dela antes de retomar.');
    return prisma.automationConversation.findUniqueOrThrow({ where: { id } });
  }
  return withConversationLock(conversation.scopeKey, async () => {
    const current = await prisma.automationConversation.findUniqueOrThrow({ where: { id } });
    if (current.state === 'STOPPED' && !consentConfirmed) throw new ValidationError('A pessoa pediu para parar. Confirme a nova autorização dela antes de retomar.');
    return prisma.automationConversation.update({ where: { id }, data: { state: 'BOT', stateReason: null } });
  });
}
export async function clearConversationMemory(userId: string, accountId: string, id: string, platform: Platform = 'INSTAGRAM') {
  const conversation = await getAutomationConversation(userId, accountId, id, platform);
  return withConversationLock(conversation.scopeKey, async () => prisma.automationConversation.update({ where: { id }, data: { memoryClearedAt: new Date(), continuationRuleId: null } }));
}

export const processInstagramAutomationEvent = async (event: InstagramAutomationEvent) => {
  const platform = event.platform || 'INSTAGRAM';
  const rawAccount = platform === 'THREADS'
    ? await prisma.threadsAccount.findUnique({ where: { threadsUserId: event.accountIgId } })
    : platform === 'X'
      ? await prisma.xAccount.findUnique({ where: { xUserId: event.accountIgId } })
    : platform === 'YOUTUBE'
      ? await prisma.youTubeAccount.findUnique({ where: { channelId: event.accountIgId } })
    : platform === 'FACEBOOK'
      ? await prisma.instagramAccount.findFirst({ where: { pageId: event.accountIgId, isActive: true, selectionPending: false } })
      : await prisma.instagramAccount.findUnique({ where: { igUserId: event.accountIgId } });
  if (!rawAccount?.isActive || ('selectionPending' in rawAccount && rawAccount.selectionPending)) return;
  const account = await ownedAutomationAccount(rawAccount.userId, rawAccount.id, platform);
  const scope = accountScope(account.id, platform);
  const isComment = event.type.startsWith('COMMENT_');
  if (isPublicReplyPlatform(platform) && !isComment || platform === 'FACEBOOK' && isComment) return;
  if (!event.senderId || event.senderId === account.externalId) return;
  const key = conversationKey(platform, account.id, event.senderId, isComment ? `PUBLIC:${event.mediaId || event.commentId}` : 'DIRECT');

  await withConversationLock(key, async assertLease => {
    let execution;
    try {
      execution = await prisma.automationExecution.create({ data: { ...scope, eventKey: event.eventKey, eventType: event.type, senderId: event.senderId,
        senderUsername: event.senderUsername == null ? event.senderUsername : truncateText(event.senderUsername, 100), eventText: event.text == null ? event.text : truncateText(event.text, 2000), mediaId: event.mediaId, commentId: event.commentId,
        sourceMessageId: event.sourceMessageId, eventAt: event.timestamp && Number.isFinite(event.timestamp) ? new Date(event.timestamp) : new Date() } });
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2002') throw error;
      // The per-conversation lease is already held. An incomplete duplicate is
      // a crashed/uncertain attempt, not permission to send the message again.
      const previous = await prisma.automationExecution.findUnique({ where: { eventKey: event.eventKey } });
      if (previous && ['RECEIVED', 'PROCESSING'].includes(previous.status)) {
        await prisma.automationExecution.update({ where: { id: previous.id }, data: { status: 'FAILED', error: 'Processamento interrompido. Confira a conversa na rede antes de reenviar; o envio não será repetido automaticamente.' } });
        if (previous.conversationId) await prisma.automationConversation.updateMany({ where: { id: previous.conversationId, state: 'BOT' }, data: { state: 'HUMAN', stateReason: 'Processamento interrompido; resultado de envio precisa de conferência.' } });
      }
      return;
    }
    const update = (data: Parameters<typeof prisma.automationExecution.update>[0]['data']) => prisma.automationExecution.update({ where: { id: execution.id }, data });
    if (!isComment && !validMessageWindow(event.timestamp)) { await update({ status: 'BLOCKED', error: 'Mensagem sem horário válido ou fora da janela de 24 horas.' }); return; }
    // Message webhooks carry only the sender id; resolve the name so the inbox shows who wrote.
    if (!isComment && !event.senderUsername && event.senderId && (platform === 'INSTAGRAM' || platform === 'FACEBOOK')) {
      try {
        const { graphGet } = require('../utils/instagram-api') as typeof import('../utils/instagram-api');
        const profile = await graphGet(`/${event.senderId}`, await getDecryptedToken(account.id), { fields: platform === 'INSTAGRAM' ? 'username,name' : 'name' });
        const name = profile?.username || profile?.name;
        if (typeof name === 'string' && name) { event = { ...event, senderUsername: name }; await update({ senderUsername: name }); }
      } catch { /* name is cosmetic; the message is processed either way */ }
    }
    let conversation = await prisma.automationConversation.upsert({ where: { scopeKey: key },
      create: { ...scope, userId: account.userId, scopeKey: key, senderId: event.senderId!, senderUsername: event.senderUsername,
        kind: isComment ? 'PUBLIC' : 'DIRECT', rootMediaId: isComment ? event.mediaId || event.commentId : null, lastInboundAt: execution.eventAt },
      update: { senderUsername: event.senderUsername } });
    await update({ conversationId: conversation.id });
    if (conversation.lastInboundAt > execution.eventAt) { await update({ status: 'SKIPPED', error: 'Evento atrasado: já existe uma mensagem mais recente nesta conversa.' }); return; }
    const previousInboundAt = conversation.lastInboundAt;
    conversation = await prisma.automationConversation.update({ where: { id: conversation.id }, data: { lastInboundAt: execution.eventAt } });
    const intent = conversationIntent(event.text || '');
    if (intent) {
      conversation = await prisma.automationConversation.update({ where: { id: conversation.id }, data: { state: intent, stateReason: 'Solicitado pela própria pessoa.', continuationRuleId: null } });
    }
    if (conversation.state !== 'BOT') { await update({ status: conversation.state === 'STOPPED' ? 'SKIPPED' : 'NEEDS_REVIEW', error: conversation.state === 'STOPPED' ? 'A pessoa pediu para parar. Não enviaremos novas respostas.' : 'Conversa reservada para atendimento humano.' }); return; }
    const [rules, agent] = await Promise.all([
      prisma.socialAutomation.findMany({ where: { ...scope, enabled: true }, orderBy: { createdAt: 'asc' } }),
      findAgent(account.id, platform),
    ]);
    const candidates = rules.filter(rule => matchesEvent(rule.trigger, event.type) && (!rule.enabledAt || execution.eventAt >= rule.enabledAt));
    const direct = candidates.filter(rule => hasKeywordMatch(rule, event.text || '')).sort((a, b) => Number(b.trigger.endsWith('_KEYWORD')) - Number(a.trigger.endsWith('_KEYWORD')));
    const continuation = !isComment && execution.eventAt.getTime() - previousInboundAt.getTime() < 24 * 3600_000 && candidates.find(rule => rule.id === conversation.continuationRuleId && rule.continueConversation && rule.replyMode === 'AI');
    const catchAllAi = isComment ? direct.find(rule => rule.trigger === 'COMMENT_ANY' && rule.replyMode === 'AI') : undefined;
    const rule = (catchAllAi && prefersConversation(event.text || '') ? catchAllAi : undefined)
      || direct.find(rule => rule.trigger.endsWith('_KEYWORD')) || continuation || direct[0];
    // A direct message no rule answers waits in the inbox for a person to reply from the app.
    if (!rule) { await update(isComment ? { status: 'SKIPPED', error: 'Nenhuma regra ativa correspondeu ao evento.' } : { status: 'NEEDS_REVIEW', error: 'Nenhuma regra respondeu: aguardando resposta manual.' }); return; }
    if (isComment && platform === 'INSTAGRAM' && rule === catchAllAi && isAddressedToSomeoneElse(event.text || '', account.username)) {
      await update({ status: 'SKIPPED', error: 'Conversa entre seguidores: o comentário responde a outra pessoa.' }); return;
    }
    await update({ status: 'PROCESSING', automationId: rule.id });
    let scopes: string[];
    try { scopes = await automationPermissions(account); }
    catch (error) { await update({ status: 'BLOCKED', error: diagnostic(error) }); return; }
    const capabilities = permissionCapabilities(platform, scopes);
    if (isComment ? !capabilities.canAutomateComments : !capabilities.canAutomateMessages) { await update({ status: 'BLOCKED', error: 'A Meta ainda não concedeu a permissão necessária para responder.' }); return; }
    const handoff = async (reason: string, suggestion?: string) => {
      await prisma.automationConversation.updateMany({ where: { id: conversation.id, state: 'BOT' }, data: { state: 'HUMAN', stateReason: reason.slice(0, 500) } });
      const current = await prisma.automationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
      await update({ status: current.state === 'STOPPED' ? 'SKIPPED' : 'NEEDS_REVIEW', responseText: suggestion || agent?.fallback || null, error: truncateText(reason, 1000) });
    };
    const count = await prisma.automationExecution.count({ where: { conversationId: conversation.id, createdAt: { gte: new Date(Date.now() - 3600_000) }, OR: [{ publicReplySent: true }, { privateReplySent: true }] } });
    if (count >= (agent?.maxRepliesPerHour ?? 10)) { await handoff('Limite de respostas nesta hora atingido. Atendimento humano necessário.'); return; }
    const isMedia = event.text === MEDIA_MESSAGE_TEXT;
    if (isMedia) {
      const askedRecently = await prisma.automationExecution.count({ where: { conversationId: conversation.id, privateReplySent: true, responseText: MEDIA_MESSAGE_REPLY, createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } } }) > 0;
      const action = mediaMessageAction({ isComment, aiAnswers: rule.replyMode === 'AI' && !!agent?.enabled && agent.autoSend, askedRecently });
      if (action === 'handoff') { await handoff('A mensagem contém mídia. Uma pessoa precisa conferir o conteúdo.'); return; }
      // The conversation stays with the assistant, so the next written message is answered.
      if (action === 'wait') { await update({ status: 'NEEDS_REVIEW', error: 'A mensagem contém mídia. Uma pessoa precisa conferir o conteúdo.' }); return; }
    }
    let response = isMedia ? MEDIA_MESSAGE_REPLY : (isComment ? rule.publicCommentReply || rule.privateCommentReply : rule.directMessageReply)?.trim() || '';
    if (rule.replyMode === 'AI' && !isMedia) {
      if (!agent?.enabled) { await update({ status: 'BLOCKED', error: 'O agente está desativado.' }); return; }
      const memorySince = new Date(Math.max(Date.now() - (agent.memoryDays ?? 7) * 86400_000, conversation.memoryClearedAt?.getTime() || 0));
      const previous = (agent.memoryDays ?? 7) > 0 ? await prisma.automationExecution.findMany({ where: { ...scope, conversationId: conversation.id,
        id: { not: execution.id }, eventAt: { gte: memorySince, lte: execution.eventAt },
        ...(isComment ? { publicReplySent: true } : {}) }, orderBy: { eventAt: 'desc' }, take: 20 }) : [];
      try {
        const input: AgentReplyInput = { text: event.text || '', kind: isComment ? 'PUBLIC' : 'DIRECT',
          username: event.senderUsername || '', history: buildConversationHistory(previous),
          postCaption: isComment && platform === 'INSTAGRAM' ? await commentedPostCaption(account.id, event.mediaId) : '' };
        const generated = await withAiRetry(() => generateAgentReply(account.userId, platform, agent, input));
        response = generated.response;
        if (generated.shouldEscalate) { await handoff(`Revisão humana recomendada: ${generated.reason}`, agent.fallback); return; }
        if (!agent.autoSend) { await handoff('Resposta gerada. Envio automático desativado: revise antes de enviar.', response); return; }
        if ([...response].length > replyLimit(platform)) { await handoff('A resposta gerada ultrapassou o limite desta rede. Revise o texto.', truncateText(response, 1000)); return; }
      } catch (error) {
        const reason = automationAiFailureReason(error);
        // A provider hiccup is not a reason to retire the assistant: this message waits for review and the next one is answered.
        if (isTransientAiFailure(error)) { await update({ status: 'NEEDS_REVIEW', responseText: null, error: reason }); return; }
        await handoff(reason); return;
      }
    }
    if (!response) { await update({ status: 'SKIPPED', error: 'Esta regra não tem uma resposta configurada.' }); return; }
    let publicReplySent = false, privateReplySent = false;
    try {
      await assertLease();
      const stillEnabled = await prisma.socialAutomation.findFirst({ where: { id: rule.id, ...scope, enabled: true } });
      if (!stillEnabled) { await update({ status: 'SKIPPED', error: 'A regra foi pausada antes do envio.' }); return; }
      const currentConversation = await prisma.automationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
      if (currentConversation.state !== 'BOT') {
        await update({ status: currentConversation.state === 'STOPPED' ? 'SKIPPED' : 'NEEDS_REVIEW', responseText: response, error: 'A conversa foi pausada antes do envio.' }); return;
      }
      if (rule.replyMode === 'AI') {
        const currentAgent = await findAgent(account.id, platform);
        if (!currentAgent?.enabled || !currentAgent.autoSend) { await handoff('O agente ou seu envio automático foi pausado antes do envio.', response); return; }
      }
      await ownedAutomationAccount(account.userId, account.id, platform);
      if (!isComment && !validMessageWindow(event.timestamp)) throw new ValidationError('A janela de resposta expirou durante o processamento.');
      let providerMessageId: string | undefined;
      if (isComment && event.commentId && (rule.replyMode === 'AI' || rule.publicCommentReply)) {
        providerMessageId = await sendAutomationResponse(account, { commentId: event.commentId }, response, async () => {
          await assertLease();
          await ownedAutomationAccount(account.userId, account.id, platform);
          const [currentRule, currentConversation, currentAgent] = await Promise.all([
            prisma.socialAutomation.findFirst({ where: { id: rule.id, ...scope, enabled: true } }),
            prisma.automationConversation.findUniqueOrThrow({ where: { id: conversation.id } }),
            rule.replyMode === 'AI' ? findAgent(account.id, platform) : null,
          ]);
          if (!currentRule || currentConversation.state !== 'BOT' || (rule.replyMode === 'AI' && (!currentAgent?.enabled || !currentAgent.autoSend))) {
            throw new ValidationError('O atendimento foi pausado antes da publicação da resposta.');
          }
        }); publicReplySent = true;
        await update({ publicReplySent, responseText: response, providerMessageId });
      }
      if (isComment && event.commentId && rule.replyMode === 'TEMPLATE' && rule.privateCommentReply) {
        if (platform !== 'INSTAGRAM' || !capabilities.canAutomateMessages) throw new ValidationError('Permissão para resposta privada ao comentário não concedida.');
        if (!event.timestamp || Date.now() - event.timestamp > 7 * 86400_000) throw new ValidationError('Resposta privada ao comentário fora da janela permitida ou sem horário verificável.');
        await sendPrivateCommentReply(account, event.commentId, rule.privateCommentReply, assertLease);
        privateReplySent = true;
      }
      if (!isComment) { providerMessageId = await sendAutomationResponse(account, { senderId: event.senderId }, response); privateReplySent = true; }
      await update({ status: publicReplySent || privateReplySent ? 'SENT' : 'SKIPPED', responseText: response, publicReplySent, privateReplySent, providerMessageId });
      if (privateReplySent && !isComment && rule.replyMode === 'AI' && rule.continueConversation) {
        await prisma.automationConversation.update({ where: { id: conversation.id }, data: { continuationRuleId: rule.id } });
      }
    } catch (error) {
      await update({ status: 'FAILED', responseText: response, publicReplySent, privateReplySent, error: diagnostic(error) });
      await prisma.automationConversation.updateMany({ where: { id: conversation.id, state: 'BOT' }, data: { state: 'HUMAN', stateReason: 'Falha ou resultado de envio incerto. Confira a conversa antes de reenviar.' } });
    }
  });
};

export const sendReviewedAutomationReply = async (userId: string, accountId: string, executionId: string, message: string, platform: Platform = 'INSTAGRAM') => {
  const account = await ownedAutomationAccount(userId, accountId, platform);
  const scope = accountScope(accountId, platform);
  const execution = await prisma.automationExecution.findFirst({ where: { id: executionId, ...scope }, include: { conversation: true } });
  if (!execution) throw new NotFoundError('Evento de automação não encontrado.');
  const isComment = execution.eventType.startsWith('COMMENT_');
  const key = execution.conversation?.scopeKey || conversationKey(platform, accountId, execution.senderId || '', isComment ? `PUBLIC:${execution.mediaId || execution.commentId}` : 'DIRECT');
  return withConversationLock(key, async assertLease => {
    const text = message.trim();
    if (!text || [...text].length > replyLimit(platform)) throw new ValidationError('Confira o texto e o limite de caracteres da resposta.');
    if (execution.conversationId) {
      const conversation = await prisma.automationConversation.findUniqueOrThrow({ where: { id: execution.conversationId } });
      if (conversation.state === 'STOPPED') throw new ValidationError('A pessoa pediu para não receber respostas.');
      if (conversation.lastInboundAt > execution.eventAt) throw new ValidationError('Há uma mensagem mais recente. Revise a conversa atual antes de responder.');
    }
    if (!isComment && !validMessageWindow(execution.eventAt.getTime())) throw new ValidationError('A janela de resposta da Meta expirou.');
    const capabilities = permissionCapabilities(platform, await automationPermissions(account));
    if (isComment ? !capabilities.canAutomateComments : !capabilities.canAutomateMessages) throw new ValidationError('Permissão da Meta não concedida para esta resposta.');
    await assertLease();
    const claim = await prisma.automationExecution.updateMany({ where: { id: executionId, ...scope, status: 'NEEDS_REVIEW' }, data: { status: 'PROCESSING' } });
    if (claim.count !== 1) throw new ConflictError('Esta resposta já foi iniciada ou enviada. Atualize a conversa.');
    try {
      const providerMessageId = await sendAutomationResponse(account, isComment ? { commentId: execution.commentId } : { senderId: execution.senderId }, text, async () => {
        await assertLease();
        await ownedAutomationAccount(userId, accountId, platform);
        if (execution.conversationId) {
          const current = await prisma.automationConversation.findUniqueOrThrow({ where: { id: execution.conversationId } });
          if (current.state === 'STOPPED' || current.lastInboundAt > execution.eventAt) throw new ValidationError('A conversa mudou antes da publicação. Revise o atendimento.');
        }
      });
      await prisma.automationExecution.update({ where: { id: executionId }, data: { status: 'SENT', responseText: text, publicReplySent: isComment, privateReplySent: !isComment, providerMessageId, humanReply: true, error: null } });
    } catch (error) {
      await prisma.automationExecution.update({ where: { id: executionId }, data: { status: 'FAILED', error: diagnostic(error) } });
      throw new ValidationError(diagnostic(error));
    }
    return { sent: true };
  });
};

// Sends the rule's Direct (private reply) for a comment whose automatic private reply failed
// before reaching Meta. Meta accepts one private reply per comment, within 7 days of it.
export const retryPrivateCommentReply = async (userId: string, accountId: string, executionId: string) => {
  const account = await ownedAutomationAccount(userId, accountId, 'INSTAGRAM');
  const scope = accountScope(accountId, 'INSTAGRAM');
  const execution = await prisma.automationExecution.findFirst({ where: { id: executionId, ...scope }, include: { conversation: true } });
  if (!execution) throw new NotFoundError('Evento de automação não encontrado.');
  if (!execution.eventType.startsWith('COMMENT_') || !execution.commentId) throw new ValidationError('Só dá para reenviar o Direct de um comentário.');
  if (execution.privateReplySent) throw new ConflictError('O Direct deste comentário já foi enviado.');
  if (execution.status !== 'FAILED') throw new ValidationError('Só dá para reenviar o Direct de um envio que falhou.');
  if (Date.now() - execution.eventAt.getTime() > 7 * 86400_000) throw new ValidationError('A Meta só permite responder no Direct até 7 dias depois do comentário.');
  const rule = execution.automationId ? await prisma.socialAutomation.findFirst({ where: { id: execution.automationId, ...scope } }) : null;
  const text = rule?.replyMode === 'TEMPLATE' ? rule.privateCommentReply?.trim() : '';
  if (!text) throw new ValidationError('A regra deste comentário não tem mensagem de Direct configurada.');
  const capabilities = permissionCapabilities('INSTAGRAM', await automationPermissions(account));
  if (!capabilities.canAutomateMessages) throw new ValidationError('Permissão para resposta privada ao comentário não concedida.');
  const key = execution.conversation?.scopeKey || conversationKey('INSTAGRAM', accountId, execution.senderId || '', `PUBLIC:${execution.mediaId || execution.commentId}`);
  return withConversationLock(key, async assertLease => {
    if (execution.conversationId) {
      const conversation = await prisma.automationConversation.findUniqueOrThrow({ where: { id: execution.conversationId } });
      if (conversation.state === 'STOPPED') throw new ValidationError('A pessoa pediu para não receber respostas.');
    }
    try {
      const messageId = await sendPrivateCommentReply(account, execution.commentId!, text, assertLease, true);
      await prisma.automationExecution.update({ where: { id: execution.id }, data: { status: 'SENT', privateReplySent: true, error: null } });
      if (execution.conversationId) await prisma.automationConversation.updateMany({ where: { id: execution.conversationId, state: 'HUMAN' }, data: { state: 'BOT', stateReason: null } });
      return { sent: true, messageId };
    } catch (error) {
      await prisma.automationExecution.update({ where: { id: execution.id }, data: { error: diagnostic(error) } });
      throw new ValidationError(diagnostic(error));
    }
  });
};

export const subscribeInstagramAccountToWebhooks = async (userId: string, accountId: string, platform: Platform = 'INSTAGRAM') => {
  const account = await ownedAutomationAccount(userId, accountId, platform);
  if (isPublicReplyPlatform(platform)) throw new ValidationError('Nesta rede as respostas públicas são consultadas periodicamente, sem configurar este webhook.');
  if (!env.WEBHOOK_VERIFY_TOKEN || !(env.FB_APP_SECRET || env.INSTAGRAM_APP_SECRET)) throw new ValidationError('Configure o recebimento de eventos da Meta no servidor.');
  const status = await getAutomationStatus(userId, accountId, true, platform);
  if (!status.canAutomateComments && !status.canAutomateMessages) throw new ValidationError('A conta ainda não tem permissões para esta automação.');
  const token = await getDecryptedToken(account.id);
  if (platform === 'INSTAGRAM' && isInstagramLoginTokenValue(token)) {
    // Instagram Login has no Facebook Page: the professional account subscribes
    // itself on graph.instagram.com (POST /me/subscribed_apps). Its webhooks are
    // signed with the Instagram app secret.
    if (!env.INSTAGRAM_APP_SECRET) throw new ValidationError('Configure o segredo do app do Instagram (INSTAGRAM_APP_SECRET) no servidor para receber eventos desta conta.');
    const igFields: string[] = [];
    if (status.canAutomateComments) igFields.push('comments');
    if (status.canAutomateMessages) igFields.push('messages');
    return graphPost('/me/subscribed_apps', token, { subscribed_fields: igFields.join(',') });
  }
  if (!status.grantedPermissions.includes('pages_manage_metadata')) throw new ValidationError('Reconecte a conta e permita receber eventos da Página vinculada.');
  // A Facebook-only company (no Instagram) verifies the Page itself.
  const page = await verifyFacebookPageLink(account.pageId!, platform === 'FACEBOOK' && account.igUserId == null ? null : account.igUserId || '', token);
  const fields = ['feed'];
  if (status.canAutomateMessages && status.grantedPermissions.includes('pages_messaging')) fields.push('messages');
  return graphPost(`/${page.id}/subscribed_apps`, token, { subscribed_fields: fields.join(',') });
};
