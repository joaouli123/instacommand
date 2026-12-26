import { truncateText } from '../utils/safe-text';
export type AutomationTrigger = 'COMMENT_ANY' | 'COMMENT_KEYWORD' | 'MESSAGE_ANY' | 'MESSAGE_KEYWORD';
export type AutomationRuleMatch = { trigger: AutomationTrigger; keywords: string[] };

export const hasKeywordMatch = (rule: AutomationRuleMatch, text: string) => {
  if (rule.trigger.endsWith('_ANY')) return true;
  const normalized = text.toLocaleLowerCase('pt-BR');
  // Whole words only (plural allowed): the keyword "app" must not fire on "whatsapp".
  return rule.keywords.some((keyword) => {
    const wanted = keyword.trim().toLocaleLowerCase('pt-BR');
    return Boolean(wanted) && new RegExp(`(?<![\\p{L}\\p{N}])${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?![\\p{L}\\p{N}])`, 'u').test(normalized);
  });
};

// Someone answering a keyword call ("comenta APP") writes a few words. A longer comment that merely
// contains the keyword is a real conversation: when the account has an AI rule for every comment, it answers.
const KEYWORD_COMMENT_MAX_WORDS = 10;
export const prefersConversation = (text: string) => text.trim().split(/\s+/).length > KEYWORD_COMMENT_MAX_WORDS;

// "@fulano concordo" is a reply between two followers; the assistant stays out of it.
export const isAddressedToSomeoneElse = (text: string, ownUsername?: string | null) => {
  const first = /^\s*@([\p{L}\p{N}._]+)/u.exec(text)?.[1]?.toLowerCase();
  if (!first || !ownUsername) return false;
  return !text.toLowerCase().includes(`@${ownUsername.toLowerCase()}`);
};

export const matchesEvent = (trigger: AutomationTrigger, eventType: AutomationTrigger) =>
  trigger.startsWith('COMMENT_') === eventType.startsWith('COMMENT_');

// Only return fixed, actionable messages. Provider errors can contain request
// URLs, credentials or input; never copy them into a conversation/history.
export const automationAiFailureReason = (error: unknown): string => {
  const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : null;
  const message = error instanceof Error ? error.message : '';
  if (status === 400 && /model[\s\S]*(?:no longer available|not found|not supported|deprecated|retired)/i.test(message)) {
    return 'O modelo de IA configurado não está disponível para esta conta. Confira o modelo em Configurações > Inteligência artificial. Nenhuma resposta foi enviada.';
  }
  if (status === 429) return 'O provedor de IA atingiu o limite de uso. Confira a cota disponível. Nenhuma resposta foi enviada; revise manualmente.';
  if (status === 400 || status === 401 || status === 403 || status === 503) {
    return 'O provedor recusou a configuração da IA. Confira a chave e o modelo em Configurações > Inteligência artificial. Nenhuma resposta foi enviada.';
  }
  if (status === 504) return 'A IA demorou demais para responder. Nenhuma resposta foi enviada; revise manualmente.';
  return 'A IA não gerou uma resposta segura. Revise manualmente.';
};

// The provider was busy, over its per-minute quota or slow, or returned a malformed answer: trying again may work.
export const isTransientAiFailure = (error: unknown): boolean => {
  const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : null;
  return status === 429 || status === 502 || status === 504;
};

export const AI_RETRY_DELAYS_MS = [4_000, 15_000];
export async function withAiRetry<T>(run: () => Promise<T>, delays = AI_RETRY_DELAYS_MS, wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try { return await run(); }
    catch (error) {
      if (attempt >= delays.length || !isTransientAiFailure(error)) throw error;
      await wait(delays[attempt]);
    }
  }
}

export const conversationIntent = (text: string): 'STOPPED' | 'HUMAN' | null => {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!?]+$/g, '');
  if (/^(stop|parar|pare|cancelar mensagens|sair|nao me envie mais mensagens|nao quero mais mensagens|pare de responder)$/.test(normalized)) return 'STOPPED';
  if (/\b(atendente|atendimento humano|falar com (uma pessoa|alguem|um humano)|quero uma pessoa|talk to (a human|a person|someone)|human agent|real person)\b/.test(normalized)) return 'HUMAN';
  return null;
};

export const validMessageWindow = (timestamp: number | undefined, now = Date.now()) =>
  typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp <= now + 60_000 && now - timestamp < 24 * 3600_000;

export function buildConversationHistory(events: Array<{ eventText: string | null; responseText: string | null; publicReplySent: boolean; privateReplySent: boolean; eventAt: Date }>, maxChars = 12_000) {
  const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  let size = 0;
  for (const event of [...events].sort((a, b) => b.eventAt.getTime() - a.eventAt.getTime())) {
    const pair: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    if (event.eventText) pair.push({ role: 'user', text: truncateText(event.eventText, 2000) });
    if ((event.publicReplySent || event.privateReplySent) && event.responseText) pair.push({ role: 'assistant', text: truncateText(event.responseText, 1000) });
    const length = pair.reduce((sum, turn) => sum + turn.text.length, 0);
    if (size + length > maxChars) break;
    size += length;
    turns.unshift(...pair);
  }
  return turns;
}

// The assistant only reads text. Someone who sends an audio or a photo used to get silence and, worse,
// the conversation left the assistant for good. Now it asks for text once a day and keeps answering.
export const MEDIA_MESSAGE_TEXT = '[Mensagem com mídia]';
export const MEDIA_MESSAGE_REPLY = 'Não consigo abrir áudio, foto ou vídeo por aqui. Me conta por escrito o que você precisa?';
export const mediaMessageAction = (input: { isComment: boolean; aiAnswers: boolean; askedRecently: boolean }): 'handoff' | 'ask' | 'wait' =>
  input.isComment || !input.aiAnswers ? 'handoff' : input.askedRecently ? 'wait' : 'ask';
