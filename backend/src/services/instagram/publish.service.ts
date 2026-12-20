import { isFacebookOnly, requireInstagramUserId } from './account-kind';
import { Prisma } from '@prisma/client';
import { getPrisma } from '../../lib/prisma';
import { assertSameWorkspace } from '../workspace-links';

import { graphPost, graphGet, graphDelete as apiDelete } from '../../utils/instagram-api';
import { threadsReplyControlParam } from '../threads-settings';
import { getDecryptedToken, getDecryptedThreadsToken, getInstagramGrantedPermissions } from './auth.service';
import { notifyPublishFailure } from '../notifications.service';
import { ConflictError } from '../../utils/errors';
import { verifyFacebookPageLink } from './facebook-link.service';
import { assertPostReady } from '../post-readiness';
import { normalizeMediaUrl } from '../../utils/public-media';
import { InstagramAdvancedSettings, validateInstagramAdvancedSettings } from './advanced-settings';
import { mediaPreviewUrl } from '../../utils/meta-media';
import { instagramImage } from './image-delivery';
import { graphUsagePercent, isTransientGraphError, jitter } from '../../utils/graph-health';
import { LATE_PUBLISH_WINDOW_MS, MISSED_SCHEDULE_MESSAGE } from '../../utils/publish-timing';
import { assertTokenSupports } from './instagram-login-capabilities';

/** Keeps Meta's code and reason in the post's error, so a refusal can be acted on. */
const publishFailure = (error: unknown) => {
  if (error && typeof error === 'object' && ('metaCode' in error || 'fbtraceId' in error)) {
    const { metaGraphPublicMessage } = require('../../middleware/errorHandler') as typeof import('../../middleware/errorHandler');
    return metaGraphPublicMessage(error as Parameters<typeof metaGraphPublicMessage>[0]);
  }
  return error instanceof Error ? error.message : 'falha desconhecida';
};

// Shown when a post targets Instagram on a Facebook-only company.
const FACEBOOK_ONLY_PUBLISH_MESSAGE = 'Esta empresa é só uma Página do Facebook, sem Instagram vinculado. Desmarque o Instagram e publique no Facebook.';
const prisma = getPrisma();

// A queued job can outlive the connection that originally authorized it.
// Re-read connection state at delivery time, not just when scheduling the post.
const assertConnectedForPublish = async (network: 'instagram' | 'threads', accountId: string | null, userId: string) => {
  const account = accountId
    ? network === 'instagram'
      ? await prisma.instagramAccount.findUnique({ where: { id: accountId }, select: { isActive: true, userId: true } })
      : await prisma.threadsAccount.findUnique({ where: { id: accountId }, select: { isActive: true, userId: true } })
    : null;
  if (!account?.isActive || account.userId !== userId) {
    throw new Error(`A conta do ${network === 'instagram' ? 'Instagram/Facebook' : 'Threads'} está desconectada. Reconecte a conta antes de publicar.`);
  }
};

export const createMediaContainer = async (
  igUserId: string,
  token: string,
  mediaType: string,
  mediaUrls: string[],
  caption?: string,
  advanced: { isAiGenerated?: boolean; audioId?: string | null; audioVolume?: number | null; videoVolume?: number | null; settings?: InstagramAdvancedSettings | null } = {},
) => {
  // The Audio API (audio_configuration) exists only with Facebook Login. Stop
  // before uploading anything so the post fails with a clear reason.
  if (mediaType === 'REEL' && advanced.audioId) assertTokenSupports(token, 'audio');
  let params: any = { caption };
  const prepared: string[] = [];
  for (const url of mediaUrls) prepared.push(await instagramImage(url, mediaType === 'STORY'));
  mediaUrls = prepared;
  if (advanced.isAiGenerated) params.is_ai_generated = true;
  const settings = advanced.settings;
  const collaborators = settings?.collaborators?.length ? settings.collaborators : undefined;
  if (mediaType === 'REEL' && advanced.audioId) {
    params.audio_configuration = JSON.stringify({
      audio_id: advanced.audioId,
      audio_volume: advanced.audioVolume ?? 80,
      video_volume: advanced.videoVolume ?? 60,
    });
  }

  if (mediaType === 'IMAGE') {
    params.image_url = mediaUrls[0];
    if (settings?.altTexts[0]) params.alt_text = settings.altTexts[0];
    if (settings?.userTags.length) params.user_tags = settings.userTags.map(({ username, x, y }) => ({ username, x, y }));
    if (collaborators) params.collaborators = collaborators;
  } else if (mediaType === 'REEL') {
    params.media_type = 'REELS';
    params.video_url = mediaUrls[0];
    if (collaborators) params.collaborators = collaborators;
    if (settings) {
      if (settings.shareToFeed === false) params.share_to_feed = false;
      if (settings.coverUrl) params.cover_url = normalizeMediaUrl(settings.coverUrl);
      else if (typeof settings.thumbOffset === 'number') params.thumb_offset = settings.thumbOffset;
      if (settings.trialGraduation) params.trial_params = { graduation_strategy: settings.trialGraduation };
    }
  } else if (mediaType === 'STORY') {
    params.media_type = 'STORIES';
    if (mediaUrls[0]?.match(/\.(mp4|mov)(\?|$)/i)) params.video_url = mediaUrls[0];
    else params.image_url = mediaUrls[0];
  } else if (mediaType === 'CAROUSEL') {
    const childrenContainers = [];
    for (const [index, url] of mediaUrls.entries()) {
      const isVideo = url.match(/\.(mp4|mov)(\?|$)/i);
      const childParams = isVideo
        ? { media_type: 'VIDEO', video_url: url, is_carousel_item: true }
        : { image_url: url, is_carousel_item: true };
      if (!isVideo && settings?.altTexts[index]) (childParams as Record<string, unknown>).alt_text = settings.altTexts[index];
      if (!isVideo && settings?.userTags.length) {
        const tagsForMedia = settings.userTags.filter((tag) => tag.mediaIndex === index);
        if (tagsForMedia.length) (childParams as Record<string, unknown>).user_tags = tagsForMedia.map(({ username, x, y }) => ({ username, x, y }));
      }
      const child = await graphPost(`/${igUserId}/media`, token, childParams);
      try {
        // A carousel cannot be parked per item: video items get a longer (~2 min) wait here.
        await waitForContainer(child.id, token, Boolean(isVideo), isVideo ? CAROUSEL_VIDEO_WAITS : IMAGE_WAITS);
      } catch (error) {
        throw new Error(`Mídia ${index + 1} do carrossel: ${(error as Error).message}`);
      }
      childrenContainers.push(child.id);
    }
    params.media_type = 'CAROUSEL';
    params.children = childrenContainers.join(',');
    if (collaborators) params.collaborators = collaborators;
  }

  // Location: IMAGE, REEL and the carousel parent container (never Stories).
  if (settings?.locationId && mediaType !== 'STORY') params.location_id = settings.locationId;

  const response = await graphPost(`/${igUserId}/media`, token, params);
  return response.id;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Why Instagram did not finish a container; the message is shown on the post. */
export class ContainerNotReadyError extends Error {}
/** Instagram has not finished yet: the container is still valid and may be published later. */
export class ContainerStillProcessingError extends ContainerNotReadyError {}

// Images finish in seconds; video (Reels, video Stories, video carousel items) often
// takes from 30 s to a few minutes, so it gets a longer, growing wait.
const IMAGE_WAITS = Array(10).fill(3000);
// Video gets a few quick checks in the publish job; if it is still processing, the post waits
// in the queue (INSTAGRAM_CHECK_DELAYS) instead of holding the worker.
const VIDEO_WAITS = [5000, 10000, 15000];
const CAROUSEL_VIDEO_WAITS = [5000, 10000, 15000, 15000, 15000, 20000, 20000, 20000];
/** Delays of the queued re-checks of media still processing (~25 min in all). */
export const INSTAGRAM_CHECK_DELAYS = [30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000, 300_000];
export const INSTAGRAM_PENDING_MESSAGE = 'Aguardando a rede terminar de processar o vídeo. A publicação sai sozinha assim que ele ficar pronto.';
/** A worker checking a pending post owns it until this lease ends; then the sweeper may retry. */
const CHECK_LEASE_MS = 5 * 60_000;
/** Above this share of Meta's rate limit, checks wait instead of spending calls. */
const USAGE_DEFER_PERCENT = 90;

/**
 * Waits until the container is FINISHED. Throws a ContainerNotReadyError that says whether
 * Instagram refused the media (with its reason) or is still processing it.
 */
export const waitForContainer = async (containerId: string, token: string, video: boolean, waits = video ? VIDEO_WAITS : IMAGE_WAITS) => {
  for (let attempt = 0; ; attempt++) {
    const response = await graphGet(`/${containerId}`, token, { fields: 'status_code,status' });
    if (response.status_code === 'FINISHED') return;
    if (response.status_code === 'ERROR' || response.status_code === 'EXPIRED') {
      const reason = String(response.status || '').trim();
      throw new ContainerNotReadyError(`O Instagram recusou a mídia${reason ? `: ${reason}` : '.'}`);
    }
    if (attempt >= waits.length) break;
    await sleep(waits[attempt]);
  }
  throw new ContainerStillProcessingError(`O Instagram ainda está processando ${video ? 'o vídeo' : 'a mídia'}. Nada foi publicado no Instagram; confira o arquivo e tente novamente.`);
};

export const publishContainer = async (igUserId: string, containerId: string, token: string) => {
  const response = await graphPost(`/${igUserId}/media_publish`, token, { creation_id: containerId });
  return response.id; // Returns igMediaId
};

const threadsPost = async (path: string, token: string, params: Record<string, unknown>) => {
  const url = new URL(`https://graph.threads.net${path}`);
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...params, access_token: token })) {
    if (value !== undefined && value !== null) body.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) throw new Error(data?.error?.message || `Threads API error ${response.status}`);
  return data;
};

const threadsGet = async (path: string, token: string, params: Record<string, string> = {}) => {
  const url = new URL(`https://graph.threads.net${path}`);
  url.searchParams.set('access_token', token);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) throw new Error(data?.error?.message || `Threads API error ${response.status}`);
  return data;
};

/** Threads media still processing: the container stays valid and is published later. */
export class MediaStillProcessingError extends Error {
  constructor(public network: 'THREADS' | 'X', public mediaId: string, message: string) { super(message); }
}

const threadsContainerState = async (containerId: string, token: string) => {
  const status = await threadsGet(`/${containerId}`, token, { fields: 'status,error_message' });
  if (['FINISHED', 'PUBLISHED'].includes(status.status)) return 'ready' as const;
  if (status.status === 'ERROR' || status.status === 'EXPIRED') return { error: status.error_message || 'Threads não conseguiu processar a mídia' };
  return 'processing' as const;
};

const waitForThreadsContainer = async (containerId: string, token: string, video: boolean) => {
  const waits = video ? VIDEO_WAITS : Array(12).fill(2_500);
  for (let attempt = 0; ; attempt++) {
    const state = await threadsContainerState(containerId, token);
    if (state === 'ready') return;
    if (state !== 'processing') throw new Error(state.error);
    if (attempt >= waits.length) break;
    await sleep(waits[attempt]);
  }
  if (video) throw new MediaStillProcessingError('THREADS', containerId, 'O Threads ainda está processando o vídeo.');
  throw new Error('Threads demorou mais que o esperado para processar a mídia');
};

export const publishFacebookPost = async (post: any, token: string) => {
  const pageId = post.account.pageId;
  if (!pageId) throw new Error('A conta conectada não possui uma Página do Facebook vinculada.');
  await verifyFacebookPageLink(pageId, post.account.igUserId, token);

  const caption = post.caption || '';
  if (post.mediaType === 'REEL') {
    const response = await graphPost(`/${pageId}/videos`, token, {
      file_url: post.mediaUrls[0],
      description: caption,
    });
    return response.id || response.post_id;
  }

  if (post.mediaType === 'CAROUSEL') {
    if (post.mediaUrls.some((url: string) => /\.(mp4|mov)(\?|$)/i.test(url))) {
      throw new Error('O álbum do Facebook aceita apenas fotos neste compositor. Remova os vídeos ou desmarque Facebook para este carrossel.');
    }
    const uploaded = [];
    for (const url of post.mediaUrls) {
      const photo = await graphPost(`/${pageId}/photos`, token, { url, published: false });
      uploaded.push(photo.id);
    }
    const attachedMedia: Record<string, string> = {};
    uploaded.forEach((id, index) => {
      attachedMedia[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id });
    });
    const response = await graphPost(`/${pageId}/feed`, token, { message: caption, ...attachedMedia });
    return response.id || response.post_id;
  }

  if (post.mediaType === 'STORY') {
    throw new Error('Stories do Facebook ainda não são publicados pela API usada neste workspace.');
  }

  const response = await graphPost(`/${pageId}/photos`, token, { url: post.mediaUrls[0], message: caption });
  return response.id || response.post_id;
};

export const publishThreadsPost = async (post: any, token: string) => {
  const caption = post.caption || '';
  // Who can reply goes on the top-level container (not on carousel items).
  const replyControl = threadsReplyControlParam(post.threadsSettings);
  if (!post.mediaUrls?.length) {
    const response = await threadsPost('/me/threads', token, {
      media_type: 'TEXT',
      text: caption,
      auto_publish_text: true,
      ...replyControl,
    });
    return response.id;
  }

  let containerId: string;
  if (post.mediaType === 'CAROUSEL') {
    const children = [];
    for (const url of post.mediaUrls) {
      const child = await threadsPost('/me/threads', token, {
        media_type: url.match(/\.(mp4|mov)(\?|$)/i) ? 'VIDEO' : 'IMAGE',
        ...(url.match(/\.(mp4|mov)(\?|$)/i) ? { video_url: url } : { image_url: url }),
        is_carousel_item: true,
      });
      children.push(child.id);
    }
    const parent = await threadsPost('/me/threads', token, {
      media_type: 'CAROUSEL',
      children: children.join(','),
      text: caption,
      ...replyControl,
    });
    containerId = parent.id;
  } else {
    const isVideo = post.mediaType === 'REEL' || post.mediaUrls[0].match(/\.(mp4|mov)(\?|$)/i);
    const response = await threadsPost('/me/threads', token, {
      media_type: isVideo ? 'VIDEO' : 'IMAGE',
      ...(isVideo ? { video_url: post.mediaUrls[0] } : { image_url: post.mediaUrls[0] }),
      text: caption,
      ...replyControl,
    });
    containerId = response.id;
  }

  const hasVideo = post.mediaType === 'REEL' || post.mediaUrls.some((url: string) => /\.(mp4|mov)(\?|$)/i.test(url));
  await waitForThreadsContainer(containerId, token, hasVideo);
  const published = await threadsPost('/me/threads_publish', token, { creation_id: containerId });
  return published.id;
};

/** Publishes a FINISHED container and adds the optional first comment / comment lock. */
const publishReadyInstagram = async (post: { accountId: string; userId: string; account: { igUserId: string | null } }, containerId: string, token: string, settings: InstagramAdvancedSettings | null) => {
  await assertConnectedForPublish('instagram', post.accountId, post.userId);
  const igMediaId = await publishContainer(requireInstagramUserId(post.account, FACEBOOK_ONLY_PUBLISH_MESSAGE), containerId, token);
  const advancedWarnings: string[] = [];
  if (settings?.firstComment?.trim()) {
    try {
      await graphPost(`/${igMediaId}/comments`, token, { message: settings.firstComment.trim() });
    } catch (error) {
      advancedWarnings.push(`O post foi publicado, mas o primeiro comentário não foi adicionado: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    }
  }
  if (settings?.disableComments) {
    try {
      await graphPost(`/${igMediaId}`, token, { comment_enabled: false });
    } catch (error) {
      advancedWarnings.push(`O post foi publicado, mas não foi possível desativar os comentários: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    }
  }
  // Enrichment must not turn a successful remote publication into a
  // retryable failure (which would send the same content again).
  const mediaDetails = await graphGet(`/${igMediaId}`, token, { fields: 'permalink,media_type,media_url,thumbnail_url' }).catch(() => ({}));
  return { id: igMediaId, permalink: mediaDetails.permalink, mediaUrl: mediaPreviewUrl(mediaDetails), advancedWarnings };
};

/** Meta allows 25 API publications per Instagram account in 24 h; say so instead of a vague failure. */
const assertInstagramQuota = async (igUserId: string, token: string) => {
  const limit = await graphGet(`/${igUserId}/content_publishing_limit`, token, { fields: 'quota_usage,config' }).catch(() => null);
  const entry = Array.isArray(limit?.data) ? limit.data[0] : null;
  const used = Number(entry?.quota_usage), total = Number(entry?.config?.quota_total);
  if (Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= total) {
    throw new Error(`Esta conta já fez ${used} publicações pela API nas últimas 24 h, o limite da Meta. Nada foi enviado ao Instagram; reagende para mais tarde.`);
  }
};

const instagramSettings = (post: { advancedSettings: unknown; mediaType: any; mediaUrls: string[] }): InstagramAdvancedSettings | null => post.advancedSettings
  ? validateInstagramAdvancedSettings(post.advancedSettings, post.mediaType, post.mediaUrls.length) : null;

export const publishPost = async (scheduledPostId: string, trigger?: { scheduledFor?: string }) => {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: scheduledPostId },
    include: { account: true, threadsAccount: true, xAccount: true, youtubeAccount: true, tiktokAccount: true },
  });

  if (!post) throw new Error('Post not found');
  post.mediaUrls = post.mediaUrls.map(normalizeMediaUrl);
  // Queue deliveries are not permission to publish a draft, canceled item,
  // or a newer schedule. Legacy jobs have no date, but must still be due.
  if (trigger && (post.status !== 'SCHEDULED' || post.scheduledFor > new Date()
    || (trigger.scheduledFor !== undefined && post.scheduledFor.toISOString() !== trigger.scheduledFor))) {
    return null;
  }
  // Enforce the late-send limit at the delivery boundary as well: an old queue
  // entry can be claimed before the periodic reconciler sees the restored queue.
  if (trigger && Date.now() - post.scheduledFor.getTime() > LATE_PUBLISH_WINDOW_MS) {
    const expired = await prisma.scheduledPost.updateMany({
      where: { id: post.id, status: 'SCHEDULED', updatedAt: post.updatedAt },
      data: { status: 'FAILED', errorMessage: MISSED_SCHEDULE_MESSAGE },
    });
    if (expired.count) await notifyPublishFailure(post.userId, post.id, MISSED_SCHEDULE_MESSAGE).catch(() => undefined);
    return null;
  }
  if (post.status === 'PUBLISHED') {
    if (post.publishedPostId) {
      const existing = await prisma.publishedPost.findUnique({ where: { id: post.publishedPostId } });
      if (existing) return existing;
    }
    throw new ConflictError('Esta publicação já foi concluída e não pode ser enviada novamente.');
  }
  if (post.status === 'PROCESSING') {
    throw new ConflictError('Esta publicação já está sendo processada. Aguarde o resultado antes de tentar novamente.');
  }
  assertPostReady(post);

  // Compare-and-set before any network write. The loser must not enter the
  // failure handler and reset the winner's PROCESSING status.
  const claimed = await prisma.scheduledPost.updateMany({
    where: { id: post.id, status: post.status, updatedAt: post.updatedAt },
    data: { status: 'PROCESSING', errorMessage: null },
  });
  if (claimed.count !== 1) {
    if (trigger) return null;
    throw new ConflictError('Esta publicação mudou ou já está sendo enviada. Atualize a tela antes de tentar novamente.');
  }

  try {
    // A Facebook-only company (a Page without Instagram) defaults to its Page.
    const platforms = post.platforms?.length ? post.platforms : [isFacebookOnly(post.account) ? 'FACEBOOK' : 'INSTAGRAM'];
    // A post scheduled before companies were separated must still go only to its own company's profiles.
    assertSameWorkspace(post.accountId, [
      { network: 'THREADS', account: platforms.includes('THREADS') ? post.threadsAccount : null },
      { network: 'X', account: platforms.includes('X') ? post.xAccount : null },
      { network: 'YOUTUBE', account: platforms.includes('YOUTUBE') ? post.youtubeAccount : null },
      { network: 'TIKTOK', account: platforms.includes('TIKTOK') ? post.tiktokAccount : null },
    ]);
    const results: Record<string, unknown> = {};
    const errors: string[] = [];
    let instagramPending: string | null = null;
    const pendingNetworks: PendingNetworks = {};

    if (platforms.includes('INSTAGRAM')) {
      try {
        // Checked before any token or network use.
        const igUserId = requireInstagramUserId(post.account, FACEBOOK_ONLY_PUBLISH_MESSAGE);
        await assertConnectedForPublish('instagram', post.accountId, post.userId);
        const token = await getDecryptedToken(post.accountId);
        // Re-validate stored options against the current media type so a
        // draft edited elsewhere never sends a parameter Meta would reject.
        const settings = instagramSettings(post);
        if (settings?.firstComment?.trim() || settings?.disableComments) {
          let permissions: string[];
          try {
            permissions = await getInstagramGrantedPermissions(post.accountId);
          } catch {
            throw new Error('Não foi possível confirmar a liberação dos comentários pela Meta. Confira a conexão; nenhum post foi enviado ao Instagram.');
          }
          if (!permissions.includes('instagram_manage_comments')) {
            throw new Error('A Meta ainda não liberou o controle de comentários para este sistema. O administrador precisa pedir aprovação e reconectar a conta. Nenhum post foi enviado ao Instagram.');
          }
        }
        await assertInstagramQuota(igUserId, token);
        const containerId = await createMediaContainer(igUserId, token, post.mediaType, post.mediaUrls, post.caption || undefined, {
          isAiGenerated: post.isAiGenerated,
          audioId: post.instagramAudioId,
          audioVolume: post.instagramAudioVolume,
          videoVolume: post.instagramVideoVolume,
          settings,
        });
        const isVideo = post.mediaType === 'REEL' || (post.mediaType === 'STORY' && /\.(mp4|mov)(\?|$)/i.test(post.mediaUrls[0] || ''));
        try {
          await waitForContainer(containerId, token, isVideo);
        } catch (error) {
          if (!(isVideo && error instanceof ContainerStillProcessingError)) throw error;
          instagramPending = containerId;
          pendingNetworks.INSTAGRAM = { id: containerId };
        }
        if (!instagramPending) results.INSTAGRAM = await publishReadyInstagram(post, containerId, token, settings);
      } catch (error) {
        errors.push(`Instagram: ${publishFailure(error)}`);
      }
    }

    if (platforms.includes('FACEBOOK')) {
      try {
        await assertConnectedForPublish('instagram', post.accountId, post.userId);
        const token = await getDecryptedToken(post.accountId);
        const facebookPostId = await publishFacebookPost(post, token);
        results.FACEBOOK = { id: facebookPostId };
      } catch (error) {
        errors.push(`Facebook: ${publishFailure(error)}`);
      }
    }

    if (platforms.includes('THREADS')) {
      try {
        if (!post.threadsAccount) throw new Error('Conecte uma conta do Threads antes de publicar.');
        await assertConnectedForPublish('threads', post.threadsAccount.id, post.userId);
        const token = await getDecryptedThreadsToken(post.threadsAccount.id);
        const threadsPostId = await publishThreadsPost(post, token);
        results.THREADS = { id: threadsPostId };
      } catch (error) {
        if (error instanceof MediaStillProcessingError) pendingNetworks.THREADS = { id: error.mediaId };
        else errors.push(`Threads: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      }
    }

    if (platforms.includes('X')) {
      try {
        if (!post.xAccount || !post.xAccount.isActive || post.xAccount.userId !== post.userId) throw new Error('Conecte uma conta do X antes de publicar.');
        // Loaded on demand so publishing to the other networks never depends on the X client.
        const { publishXPost } = require('../x.service') as typeof import('../x.service');
        const xPostId = await publishXPost(post, post.xAccount.id);
        results.X = { id: xPostId, url: `https://x.com/${post.xAccount.username}/status/${xPostId}` };
      } catch (error) {
        if (error instanceof Error && (error as { pendingXMediaId?: string }).pendingXMediaId) pendingNetworks.X = { id: (error as unknown as { pendingXMediaId: string }).pendingXMediaId };
        else errors.push(`X: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      }
    }

    if (platforms.includes('YOUTUBE')) {
      try {
        if (!post.youtubeAccount || !post.youtubeAccount.isActive || post.youtubeAccount.userId !== post.userId) throw new Error('Conecte um canal do YouTube antes de publicar.');
        // Loaded on demand so publishing to the other networks never depends on the YouTube client.
        const { publishYouTubeVideo } = require('../youtube.service') as typeof import('../youtube.service');
        const video = await publishYouTubeVideo(post, post.youtubeAccount.id);
        results.YOUTUBE = { id: video.id, url: video.url, privacyStatus: video.privacyStatus, advancedWarnings: video.warnings };
      } catch (error) {
        errors.push(`YouTube: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      }
    }

    if (platforms.includes('TIKTOK')) {
      try {
        if (!post.tiktokAccount || !post.tiktokAccount.isActive || post.tiktokAccount.userId !== post.userId) throw new Error('Conecte um perfil do TikTok antes de publicar.');
        // Loaded on demand so publishing to the other networks never depends on the TikTok client.
        const { publishTikTokVideo } = require('../tiktok.service') as typeof import('../tiktok.service');
        const video = await publishTikTokVideo(post, post.tiktokAccount.id);
        results.TIKTOK = { id: video.postId, publishId: video.publishId, url: video.url, status: video.status, advancedWarnings: video.warnings };
      } catch (error) {
        errors.push(`TikTok: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      }
    }

    if (Object.keys(pendingNetworks).length) {
      // The other networks are done; only media still processing is left. Keep the results with
      // the post and re-check in the queue, without creating new containers.
      await parkPending(scheduledPostId, { attempt: 0, since: Date.now(), networks: pendingNetworks, results, errors });
      return null;
    }
    return await recordOutcome(post, results, errors);
  } catch (error: any) {
    await failPost(post, error);
    throw error;
  }
};

type PendingNetworkId = 'INSTAGRAM' | 'THREADS' | 'X';
type PendingNetworks = Partial<Record<PendingNetworkId, { id: string }>>;
type PublishPending = { attempt: number; since: number; networks: PendingNetworks; results: Record<string, unknown>; errors: string[] };
const NETWORK_LABEL: Record<PendingNetworkId, string> = { INSTAGRAM: 'Instagram', THREADS: 'Threads', X: 'X' };

/** Reads the stored pending state, including the first Instagram-only shape. */
export const readPending = (value: unknown): PublishPending | null => {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, any>;
  const networks: PendingNetworks = raw.networks || (raw.containerId ? { INSTAGRAM: { id: String(raw.containerId) } } : {});
  return { attempt: Number(raw.attempt) || 0, since: Number(raw.since) || Date.now(), networks, results: raw.results || {}, errors: Array.isArray(raw.errors) ? raw.errors : [] };
};

const parkPending = async (scheduledPostId: string, pending: PublishPending) => {
  const delay = INSTAGRAM_CHECK_DELAYS[pending.attempt] + jitter(5_000);
  await prisma.scheduledPost.update({ where: { id: scheduledPostId }, data: {
    errorMessage: INSTAGRAM_PENDING_MESSAGE, instagramPending: pending as any, nextCheckAt: new Date(Date.now() + delay),
  } });
  await scheduleInstagramCheck(scheduledPostId, pending.attempt, delay);
};

const scheduleInstagramCheck = async (scheduledPostId: string, attempt: number, delay: number, suffix = '') => {
  // Loaded on demand: the queue needs Redis, which the publishing helpers do not.
  const { publishQueue } = require('../scheduler.service') as typeof import('../scheduler.service');
  await publishQueue.add('instagram-check', { scheduledPostId, attempt }, { jobId: `${scheduledPostId}-ig-${attempt}${suffix}`, delay, removeOnComplete: 1000, removeOnFail: 1000 });
};

const failPost = async (post: { id: string; userId: string }, error: any) => {
  await prisma.scheduledPost.update({ where: { id: post.id }, data: { status: 'FAILED', errorMessage: error.message } });
  await notifyPublishFailure(post.userId, post.id, error.message || 'A publicação não foi concluída.').catch((notificationError) => {
    console.error('Could not create publish notification:', notificationError);
  });
};

type CheckState = 'ready' | 'processing' | { error: string };
type PendingPost = { id: string; userId: string; accountId: string; caption: string | null; mediaUrls: string[]; mediaType: any; advancedSettings: unknown;
  account: { igUserId: string | null }; threadsAccount: { id: string; threadsUserId: string } | null; xAccount: { id: string; username: string } | null };

/** Per network: one status call, and the publication of media that is ready. */
const PENDING_CHECKS: Record<PendingNetworkId, { usageBound: boolean; state: (post: PendingPost, id: string) => Promise<CheckState>; publish: (post: PendingPost, id: string) => Promise<Record<string, unknown>> }> = {
  INSTAGRAM: {
    usageBound: true,
    state: async (post, id) => {
      const response = await graphGet(`/${id}`, await getDecryptedToken(post.accountId), { fields: 'status_code,status' });
      if (response.status_code === 'FINISHED') return 'ready';
      if (response.status_code === 'ERROR' || response.status_code === 'EXPIRED') {
        const reason = String(response.status || '').trim();
        return { error: `O Instagram recusou a mídia${reason ? `: ${reason}` : '.'}` };
      }
      return 'processing';
    },
    publish: (post, id) => getDecryptedToken(post.accountId).then((token) => publishReadyInstagram(post, id, token, instagramSettings(post))),
  },
  THREADS: {
    usageBound: false,
    state: async (post, id) => {
      if (!post.threadsAccount) return { error: 'Conecte uma conta do Threads antes de publicar.' };
      return threadsContainerState(id, await getDecryptedThreadsToken(post.threadsAccount.id));
    },
    publish: async (post, id) => {
      const published = await threadsPost('/me/threads_publish', await getDecryptedThreadsToken(post.threadsAccount!.id), { creation_id: id });
      return { id: published.id };
    },
  },
  X: {
    usageBound: false,
    state: async (post, id) => {
      if (!post.xAccount) return { error: 'Conecte uma conta do X antes de publicar.' };
      const { xMediaState } = require('../x.service') as typeof import('../x.service');
      return xMediaState(post.xAccount.id, id);
    },
    publish: async (post, id) => {
      const { publishXPostWithMedia } = require('../x.service') as typeof import('../x.service');
      const xPostId = await publishXPostWithMedia(post, post.xAccount!.id, [id]);
      return { id: xPostId, url: `https://x.com/${post.xAccount!.username}/status/${xPostId}` };
    },
  },
};

/**
 * One queued check of the media still processing (one status call per pending network). Publishes
 * the SAME container/media when it is ready; never creates new ones nor re-sends finished networks.
 * The check first takes a lease (attempt + nextCheckAt), so replicas and duplicated jobs skip it.
 */
export const resumeInstagramPublish = async (scheduledPostId: string, attempt: number) => {
  const post = await prisma.scheduledPost.findUnique({ where: { id: scheduledPostId }, include: { account: true, threadsAccount: true, xAccount: true } });
  const pending = readPending(post?.instagramPending);
  if (!post || post.status !== 'PROCESSING' || !pending || pending.attempt !== attempt) return null;
  const claimed = await prisma.scheduledPost.updateMany({ where: { id: post.id, status: 'PROCESSING', updatedAt: post.updatedAt },
    data: { instagramPending: { ...pending, attempt: attempt + 1 } as any, nextCheckAt: new Date(Date.now() + CHECK_LEASE_MS) } });
  if (!claimed.count) return null;

  const { results, errors } = pending;
  const remaining: PendingNetworks = {};
  for (const [network, entry] of Object.entries(pending.networks) as Array<[PendingNetworkId, { id: string }]>) {
    const check = PENDING_CHECKS[network];
    const label = NETWORK_LABEL[network];
    // Close to Meta's rate limit: wait for the next check instead of spending a call.
    if (check.usageBound && graphUsagePercent(await getDecryptedToken(post.accountId)) >= USAGE_DEFER_PERCENT) { remaining[network] = entry; continue; }
    try {
      const state = await check.state(post as PendingPost, entry.id);
      if (state === 'processing') { remaining[network] = entry; continue; }
      if (state !== 'ready') { errors.push(`${label}: ${state.error}`); logPublish(network, 'refused', pending.since, state.error); continue; }
      results[network] = { ...(await check.publish(post as PendingPost, entry.id)), waitedMs: Date.now() - pending.since };
      logPublish(network, 'published', pending.since);
    } catch (error) {
      if (isTransientGraphError(error)) { remaining[network] = entry; continue; }
      errors.push(`${label}: ${publishFailure(error)}`);
      logPublish(network, 'failed', pending.since, publishFailure(error));
    }
  }

  const left = Object.keys(remaining) as PendingNetworkId[];
  if (left.length && attempt + 1 < INSTAGRAM_CHECK_DELAYS.length) {
    await parkPending(post.id, { ...pending, attempt: attempt + 1, networks: remaining, results, errors });
    return null;
  }
  for (const network of left) {
    errors.push(`${NETWORK_LABEL[network]}: A rede não terminou de processar o vídeo em cerca de 25 minutos. Nada foi publicado nela; confira o arquivo e tente novamente.`);
    logPublish(network, 'timeout', pending.since);
  }
  await prisma.scheduledPost.update({ where: { id: post.id }, data: { instagramPending: Prisma.DbNull, nextCheckAt: null } });
  try {
    return await recordOutcome(post, results, errors);
  } catch (error: any) {
    await failPost(post, error);
    return null;
  }
};

/** One structured line per outcome: enough to follow waiting time and failure reasons in the logs. */
const logPublish = (network: string, outcome: string, since: number, reason?: string) =>
  console.info('[publish-pending]', JSON.stringify({ network, outcome, waitedMs: Date.now() - since, ...(reason ? { reason: reason.slice(0, 160) } : {}) }));

/**
 * Re-queues checks whose job was lost (Redis restart) or whose worker died mid-check: posts with
 * pending media and an overdue nextCheckAt, in small batches. Cheap: indexed on (status, nextCheckAt).
 */
export const sweepPendingChecks = async (batch = 200) => {
  const overdue = await prisma.scheduledPost.findMany({
    where: { status: 'PROCESSING', nextCheckAt: { lt: new Date(Date.now() - 60_000) } },
    select: { id: true, instagramPending: true }, orderBy: { nextCheckAt: 'asc' }, take: batch,
  });
  const minute = Math.floor(Date.now() / 60_000);
  for (const post of overdue) {
    const pending = readPending(post.instagramPending);
    if (pending) await scheduleInstagramCheck(post.id, pending.attempt, jitter(10_000), `-s${minute}`);
  }
  return overdue.length;
};

const recordOutcome = async (post: { id: string; userId: string; accountId: string; mediaType: any; caption: string | null }, results: Record<string, unknown>, errors: string[]) => {
    const scheduledPostId = post.id;
    const successfulPlatforms = Object.keys(results);
    if (!successfulPlatforms.length) throw new Error(errors.join(' | ') || 'Nenhuma plataforma publicou o conteúdo.');

    const instagramResult = results.INSTAGRAM as { id?: string; permalink?: string; mediaUrl?: string } | undefined;
    const facebookResult = results.FACEBOOK as { id?: string } | undefined;
    const threadsResult = results.THREADS as { id?: string } | undefined;
    const xResult = results.X as { id?: string } | undefined;
    const youtubeResult = results.YOUTUBE as { id?: string } | undefined;
    const tiktokResult = results.TIKTOK as { id?: string | null; publishId?: string } | undefined;
    const published = await prisma.publishedPost.create({
      data: {
        accountId: post.accountId,
        igMediaId: instagramResult?.id,
        facebookPostId: facebookResult?.id,
        threadsPostId: threadsResult?.id,
        xPostId: xResult?.id,
        youtubeVideoId: youtubeResult?.id,
        tiktokPublishId: tiktokResult?.publishId,
        tiktokPostId: tiktokResult?.id ?? undefined,
        publishResults: JSON.parse(JSON.stringify(results)),
        igMediaUrl: instagramResult?.mediaUrl,
        igPermalink: instagramResult?.permalink,
        mediaType: post.mediaType,
        caption: post.caption,
      },
    });

    await prisma.scheduledPost.update({
      where: { id: scheduledPostId },
      data: {
        status: errors.length ? 'PUBLISHED' : 'PUBLISHED',
        publishedPostId: published.id,
        errorMessage: errors.length ? errors.join(' | ') : null,
      },
    });

    if (errors.length) {
      await notifyPublishFailure(post.userId, scheduledPostId, errors.join(' | ')).catch((notificationError) => {
        console.error('Could not create publish notification:', notificationError);
      });
    }

    return published;
};

export const deleteFacebookPost = async (facebookPostId: string, accountId: string) => {
  const token = await getDecryptedToken(accountId);
  return apiDelete(`/${facebookPostId}`, token);
};

export const deleteThreadsPost = async (threadsPostId: string, threadsAccountId: string) => {
  const token = await getDecryptedThreadsToken(threadsAccountId);
  const url = new URL(`https://graph.threads.net/${threadsPostId}`);
  url.searchParams.set('access_token', token);
  const response = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(30_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error || data?.success === false) {
    throw new Error(data?.error?.message || `Threads API error ${response.status}`);
  }
  return data;
};
