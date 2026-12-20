import { isFacebookOnly } from '../services/instagram/account-kind';
import { getPrisma } from '../lib/prisma';
import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../middleware/auth';
import { MediaType, PostStatus, Prisma } from '@prisma/client';
import { schedulePost, cancelScheduledPost } from '../services/scheduler.service';
import { publishPost, deleteFacebookPost, deleteThreadsPost } from '../services/instagram/publish.service';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { env } from '../config/env';
import { assertPostReady, SUPPORTED_PLATFORMS, TEXT_PLATFORMS, textLimitFor, X_MAX_MEDIA, X_TEXT_LIMIT, xTextLength } from '../services/post-readiness';
import { deleteXPost } from '../services/x.service';
import { validateYouTubeSettings } from '../services/youtube-settings';
import { validateThreadsSettings } from '../services/threads-settings';
import { validateTikTokSettings } from '../services/tiktok-settings';
import { assertSameWorkspace } from '../services/workspace-links';
import { deleteYouTubeVideo } from '../services/youtube.service';

/** Rules for X on top of the shared ones: 280 characters and up to 4 media. */
const xRuleError = (platforms: string[], caption: unknown, mediaCount: number) => {
  if (!platforms.includes('X')) return null;
  if (xTextLength(String(caption || '')) > X_TEXT_LIMIT) return `O texto passa de ${X_TEXT_LIMIT} caracteres no X (links contam 23 e emojis contam 2). Encurte a legenda ou desmarque o X.`;
  if (mediaCount > X_MAX_MEDIA) return `O X aceita até ${X_MAX_MEDIA} mídias por post.`;
  return null;
};
import { AppError, ConflictError } from '../utils/errors';
import { importMediaFromUrl, type ImportedMedia } from '../services/media-import.service';
import { publicMediaBase, normalizeMediaUrl } from '../utils/public-media';
import { publicMetaMessage } from '../utils/public-meta-message';
import { graphGet } from '../utils/instagram-api';
import { getDecryptedToken } from '../services/instagram/auth.service';
import { INSTAGRAM_LOGIN_UNSUPPORTED_MESSAGES, isInstagramLoginAccount, isInstagramLoginTokenValue } from '../services/instagram/instagram-login-capabilities';
import { hasInstagramAdvancedOptions, validateInstagramAdvancedSettings } from '../services/instagram/advanced-settings';
import { searchInstagramLocations } from '../services/instagram/locations.service';
import { detectMediaSignature, SUPPORTED_MEDIA_DESCRIPTION } from '../utils/media-signature';

import { createUploadLink, dropPage, readDrop, recordDrop, verifyUploadToken } from '../services/upload-link.service';

// A Facebook-only company (a Page without Instagram) cannot target Instagram.
const FACEBOOK_ONLY_POST_MESSAGE = 'Esta empresa é só uma Página do Facebook, sem Instagram vinculado. Desmarque o Instagram e publique no Facebook.';
const router = Router();
const prisma = getPrisma();

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // Never serve an unvalidated file, even while it is still streaming.
    const dir = path.resolve(process.cwd(), env.MEDIA_UPLOAD_DIR, '.incoming');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    cb(null, `${crypto.randomUUID()}.part`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 300 * 1024 * 1024, files: 10, fields: 20, fieldSize: 64 * 1024, parts: 30 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime'].includes(file.mimetype)) return cb(null, true);
    return cb(new Error('Apenas imagens e vídeos são aceitos.'));
  },
});

const wantsHtml = (req: any) => !String(req.headers.accept || '').includes('application/json') && Boolean(req.accepts('html'));

// Page the user opens to send images straight from their computer/phone. The
// claude.ai chat cannot hand attached images to the connector, so the user
// uploads here and Claude reads this exact batch with get_uploaded_media.
router.get('/drop/:token', (req: any, res) => {
  const token = String(req.params.token || '');
  if (!verifyUploadToken(token)) { res.status(401).type('html').send(dropPage({ error: 'Link expirado. Peça ao Claude um novo link de envio.' })); return; }
  res.type('html').send(dropPage({ batch: readDrop(token) }));
});

router.post('/drop/:token', (req: any, res, next) => {
  const token = String(req.params.token || '');
  if (!verifyUploadToken(token)) {
    res.status(401).json({ error: 'Link de envio inválido ou expirado. Gere outro com create_media_upload_link.' });
    return;
  }
  handleUpload(req, res, next, async (urls) => {
    const batch = recordDrop(token, urls);
    if (wantsHtml(req)) { res.status(201).type('html').send(dropPage({ batch, sent: urls.length })); return; }
    res.status(201).json({ urls, batch: batch.map((item) => item.url) });
  });
});

router.use(authenticate);

router.post('/', async (req: any, res, next) => {
  try {
    const { accountId, threadsAccountId, xAccountId, youtubeAccountId, mediaType, mediaUrls, caption, hashtags, platforms, scheduledFor, status,
      isAiGenerated, instagramAudioId, instagramAudioTitle, instagramAudioArtist,
      instagramAudioVolume, instagramVideoVolume, advancedSettings, youtubeSettings, tiktokAccountId, tiktokSettings, threadsSettings } = req.body;
    if (status !== undefined && !['DRAFT', 'SCHEDULED'].includes(status)) return res.status(400).json({ error: 'Status de criação inválido.' });
    let normalizedPlatforms = Array.isArray(platforms) && platforms.length ? platforms : ['INSTAGRAM'];
    const textOnlyThreads = normalizedPlatforms.every((platform: string) => TEXT_PLATFORMS.includes(platform));
    const unsupportedPlatform = normalizedPlatforms.find((platform: unknown) => !SUPPORTED_PLATFORMS.includes(String(platform)));
    if (unsupportedPlatform) return res.status(400).json({ error: `Plataforma não suportada: ${unsupportedPlatform}` });
    const account = await prisma.instagramAccount.findFirst({ where: { id: accountId, userId: req.user.id, isActive: true } });
    if (!account) return res.status(400).json({ error: 'Selecione uma conta do Instagram conectada.' });
    if (isFacebookOnly(account)) {
      // Facebook-only company (a Page without Instagram): posts go to the Page.
      if (!(Array.isArray(platforms) && platforms.length)) normalizedPlatforms = ['FACEBOOK'];
      else if (normalizedPlatforms.includes('INSTAGRAM')) return res.status(400).json({ error: FACEBOOK_ONLY_POST_MESSAGE });
    }
    const threadsAccount = threadsAccountId
      ? await prisma.threadsAccount.findFirst({ where: { id: threadsAccountId, userId: req.user.id, isActive: true } })
      : null;
    if (normalizedPlatforms.includes('THREADS') && !threadsAccount) {
      return res.status(400).json({ error: 'Conecte uma conta do Threads antes de selecionar essa plataforma.' });
    }
    const xAccount = xAccountId
      ? await prisma.xAccount.findFirst({ where: { id: xAccountId, userId: req.user.id, isActive: true } })
      : null;
    if (normalizedPlatforms.includes('X') && !xAccount) {
      return res.status(400).json({ error: 'Conecte uma conta do X antes de selecionar essa plataforma.' });
    }
    const youtubeAccount = youtubeAccountId
      ? await prisma.youTubeAccount.findFirst({ where: { id: youtubeAccountId, userId: req.user.id, isActive: true } })
      : null;
    if (normalizedPlatforms.includes('YOUTUBE') && !youtubeAccount) {
      return res.status(400).json({ error: 'Conecte um canal do YouTube antes de selecionar essa plataforma.' });
    }
    const tiktokAccount = tiktokAccountId
      ? await prisma.tikTokAccount.findFirst({ where: { id: tiktokAccountId, userId: req.user.id, isActive: true } })
      : null;
    if (normalizedPlatforms.includes('TIKTOK') && !tiktokAccount) {
      return res.status(400).json({ error: 'Conecte um perfil do TikTok antes de selecionar essa plataforma.' });
    }
    assertSameWorkspace(account.id, [
      { network: 'THREADS', account: normalizedPlatforms.includes('THREADS') ? threadsAccount : null },
      { network: 'X', account: normalizedPlatforms.includes('X') ? xAccount : null },
      { network: 'YOUTUBE', account: normalizedPlatforms.includes('YOUTUBE') ? youtubeAccount : null },
      { network: 'TIKTOK', account: normalizedPlatforms.includes('TIKTOK') ? tiktokAccount : null },
    ]);
    const normalizedYouTubeSettings = normalizedPlatforms.includes('YOUTUBE') ? validateYouTubeSettings(youtubeSettings) : null;
    const normalizedTikTokSettings = normalizedPlatforms.includes('TIKTOK') ? validateTikTokSettings(tiktokSettings) : null;
    const normalizedThreadsSettings = normalizedPlatforms.includes('THREADS') ? validateThreadsSettings(threadsSettings) : null;
    if (normalizedPlatforms.includes('FACEBOOK') && !account.pageId) {
      return res.status(400).json({ error: 'A conta selecionada não possui uma Página do Facebook vinculada.' });
    }
    const xError = xRuleError(normalizedPlatforms, caption, Array.isArray(mediaUrls) ? mediaUrls.length : 0);
    if (xError) return res.status(400).json({ error: xError });
    if (!Array.isArray(mediaUrls) || (mediaUrls.length === 0 && !textOnlyThreads)) {
      return res.status(400).json({ error: 'Envie pelo menos uma mídia.' });
    }
    if (textOnlyThreads && mediaUrls.length === 0 && !String(caption || '').trim()) {
      return res.status(400).json({ error: 'Escreva um texto antes de publicar só texto.' });
    }
    if (!['IMAGE', 'CAROUSEL', 'REEL', 'STORY', 'TEXT'].includes(mediaType)) {
      return res.status(400).json({ error: 'Formato de publicação inválido.' });
    }
    if (mediaType === 'TEXT' && (!textOnlyThreads || mediaUrls.length > 0 || !String(caption || '').trim() || [...String(caption)].length > textLimitFor(normalizedPlatforms))) {
      return res.status(400).json({ error: `Post de texto exige somente Threads e/ou X, sem mídia e com até ${textLimitFor(normalizedPlatforms)} caracteres.` });
    }
    if (mediaType === 'STORY' && normalizedPlatforms.some((platform: string) => platform !== 'INSTAGRAM')) {
      return res.status(400).json({ error: 'Stories só podem ser publicados pelo Instagram nesta versão da API.' });
    }
    if (isAiGenerated !== undefined && typeof isAiGenerated !== 'boolean') {
      return res.status(400).json({ error: 'A opção de conteúdo gerado por IA é inválida.' });
    }
    if (isAiGenerated === true && !normalizedPlatforms.includes('INSTAGRAM')) {
      return res.status(400).json({ error: 'A identificação de conteúdo gerado por IA está disponível para publicações no Instagram.' });
    }
    const normalizedAudioId = instagramAudioId === undefined || instagramAudioId === null || instagramAudioId === ''
      ? null
      : typeof instagramAudioId === 'string' && /^\d{1,30}$/.test(instagramAudioId) ? instagramAudioId : undefined;
    if (normalizedAudioId === undefined) return res.status(400).json({ error: 'Escolha uma faixa de áudio válida do Instagram.' });
    if (normalizedAudioId && (mediaType !== 'REEL' || !normalizedPlatforms.includes('INSTAGRAM'))) {
      return res.status(400).json({ error: 'A música da biblioteca do Instagram só pode ser adicionada a um Reel do Instagram.' });
    }
    const validVolume = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 100;
    if (normalizedAudioId && ((instagramAudioVolume !== undefined && !validVolume(instagramAudioVolume))
      || (instagramVideoVolume !== undefined && !validVolume(instagramVideoVolume)))) {
      return res.status(400).json({ error: 'Os volumes do áudio precisam ficar entre 0 e 100.' });
    }
    if (normalizedAudioId && ((instagramAudioTitle !== undefined && (typeof instagramAudioTitle !== 'string' || instagramAudioTitle.length > 200))
      || (instagramAudioArtist !== undefined && (typeof instagramAudioArtist !== 'string' || instagramAudioArtist.length > 200)))) {
      return res.status(400).json({ error: 'Os dados da faixa de áudio são inválidos.' });
    }
    if (mediaType === 'CAROUSEL' && (mediaUrls.length < 2 || mediaUrls.length > 10)) {
      return res.status(400).json({ error: 'Um carrossel precisa ter entre 2 e 10 mídias.' });
    }
    const normalizedAdvancedSettings = validateInstagramAdvancedSettings(advancedSettings, mediaType, mediaUrls.length);
    const hasInstagramAdvancedSettings = hasInstagramAdvancedOptions(normalizedAdvancedSettings);
    if (hasInstagramAdvancedSettings && !normalizedPlatforms.includes('INSTAGRAM')) {
      return res.status(400).json({ error: 'As configurações avançadas selecionadas valem para publicações no Instagram.' });
    }
    const targetDate = new Date(scheduledFor);
    if (Number.isNaN(targetDate.getTime())) return res.status(400).json({ error: 'Data de publicação inválida.' });
    if (status === 'SCHEDULED') {
      if (targetDate <= new Date()) return res.status(400).json({ error: 'Escolha uma data futura.' });
      assertPostReady({ mediaType, mediaUrls, caption, platforms: normalizedPlatforms, youtubeSettings: normalizedYouTubeSettings, tiktokSettings: normalizedTikTokSettings });
    }

    const post = await prisma.scheduledPost.create({
      data: {
        userId: req.user.id,
        accountId,
        threadsAccountId: threadsAccount?.id,
        xAccountId: xAccount?.id,
        youtubeAccountId: youtubeAccount?.id,
        youtubeSettings: (normalizedYouTubeSettings ?? undefined) as any,
        tiktokAccountId: tiktokAccount?.id,
        tiktokSettings: (normalizedTikTokSettings ?? undefined) as any,
        threadsSettings: (normalizedThreadsSettings ?? undefined) as any,
        mediaType,
        mediaUrls,
        caption,
        hashtags: Array.isArray(hashtags) ? hashtags : [],
        platforms: normalizedPlatforms,
        isAiGenerated: isAiGenerated === true,
        instagramAudioId: normalizedAudioId,
        instagramAudioTitle: normalizedAudioId ? instagramAudioTitle || null : null,
        instagramAudioArtist: normalizedAudioId ? instagramAudioArtist || null : null,
        instagramAudioVolume: normalizedAudioId ? instagramAudioVolume ?? 80 : null,
        instagramVideoVolume: normalizedAudioId ? instagramVideoVolume ?? 60 : null,
        advancedSettings: normalizedAdvancedSettings as any,
        scheduledFor: targetDate,
        status: status || PostStatus.DRAFT,
      }
    });

    if (post.status === 'SCHEDULED') {
      await schedulePost(post.id, post.scheduledFor);
    }

    res.status(201).json(post);
  } catch (error) {
    next(error);
  }
});

/**
 * Publishing health of this customer's posts (last 7 days): posts waiting for a network to
 * process media, how long that wait took, and failures grouped by network and reason.
 */
router.get('/publish-metrics', async (req: any, res, next) => {
  try {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [waiting, published, failed] = await Promise.all([
      prisma.scheduledPost.count({ where: { userId: req.user.id, status: 'PROCESSING', nextCheckAt: { not: null } } }),
      prisma.publishedPost.findMany({ where: { account: { userId: req.user.id }, publishedAt: { gte: since } }, select: { publishResults: true }, take: 2000 }),
      prisma.scheduledPost.findMany({ where: { userId: req.user.id, updatedAt: { gte: since }, errorMessage: { not: null }, status: { in: ['FAILED', 'PUBLISHED'] } }, select: { errorMessage: true }, take: 2000 }),
    ]);
    const waits: Record<string, number[]> = {};
    for (const post of published) {
      for (const [network, result] of Object.entries((post.publishResults || {}) as Record<string, { waitedMs?: unknown }>)) {
        if (typeof result?.waitedMs === 'number') (waits[network] ||= []).push(result.waitedMs);
      }
    }
    const reasons = new Map<string, number>();
    for (const post of failed) {
      for (const part of String(post.errorMessage).split(' | ')) {
        const reason = part.replace(/\d{6,}/g, '#').slice(0, 120);
        reasons.set(reason, (reasons.get(reason) || 0) + 1);
      }
    }
    res.json({
      waitingForProcessing: waiting,
      processingWait: Object.fromEntries(Object.entries(waits).map(([network, list]) => [network, {
        count: list.length, averageSeconds: Math.round(list.reduce((sum, value) => sum + value, 0) / list.length / 1000), maxSeconds: Math.round(Math.max(...list) / 1000),
      }])),
      failures: [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([reason, count]) => ({ reason, count })),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req: any, res, next) => {
  try {
    const { status, accountId } = req.query;
    const where: any = { userId: req.user.id };
    if (status) where.status = status;
    if (accountId) where.accountId = accountId;

    const posts = await prisma.scheduledPost.findMany({
      where,
      orderBy: { scheduledFor: 'asc' },
      include: {
        publishedPost: {
          select: {
            id: true,
            igMediaId: true,
            facebookPostId: true,
            threadsPostId: true,
            xPostId: true,
            youtubeVideoId: true,
            publishResults: true,
            igPermalink: true,
            publishedAt: true,
          },
        },
      },
    });
    res.json(posts.map(post => ({ ...post, mediaUrls: post.mediaUrls.map(normalizeMediaUrl) })));
  } catch (error) {
    next(error);
  }
});

router.get('/instagram-audio', async (req: any, res, next) => {
  try {
    const accountId = String(req.query.accountId || '');
    const audioType = String(req.query.type || 'music');
    const query = String(req.query.q || '').trim();
    if (!accountId) return res.status(400).json({ error: 'Selecione uma conta do Instagram.' });
    if (!['music', 'original_sound'].includes(audioType)) return res.status(400).json({ error: 'Escolha música ou áudio original.' });
    if (query.length > 100) return res.status(400).json({ error: 'A busca de áudio deve ter até 100 caracteres.' });

    const account = await prisma.instagramAccount.findFirst({ where: { id: accountId, userId: req.user.id, isActive: true } });
    if (!account) return res.status(404).json({ error: 'A conta do Instagram selecionada não está ativa.' });
    if (isFacebookOnly(account)) return res.status(400).json({ error: 'A biblioteca de áudio é do Instagram. Esta empresa é só uma Página do Facebook.', unavailable: true });
    // The Audio API exists only with Facebook Login (Instagram Login answers code 514).
    if (isInstagramLoginAccount(account as any)) return res.status(400).json({ error: INSTAGRAM_LOGIN_UNSUPPORTED_MESSAGES.audio, unavailable: true });

    const token = await getDecryptedToken(account.id);
    if (isInstagramLoginTokenValue(token)) return res.status(400).json({ error: INSTAGRAM_LOGIN_UNSUPPORTED_MESSAGES.audio, unavailable: true });
    const response = await graphGet('/ig_audio', token, {
      ig_user_id: account.igUserId,
      audio_type: audioType,
      q: query || undefined,
      fields: 'id,title,audio_type,duration_in_ms,display_artist,cover_artwork_thumbnail_url,download_url,ig_username,profile_picture_url,is_ads_eligible,on_platform_audio_preview_link',
      limit: 30,
    });
    const items = Array.isArray(response.data) ? response.data.slice(0, 30).flatMap((track: any) => {
      if (!track?.id) return [];
      return [{
        id: String(track.id),
        title: String(track.title || 'Áudio do Instagram'),
        audioType: track.audio_type || audioType,
        durationInMs: Number.isFinite(Number(track.duration_in_ms)) ? Number(track.duration_in_ms) : null,
        artist: track.display_artist || null,
        creatorUsername: track.ig_username || null,
        coverUrl: track.cover_artwork_thumbnail_url || track.profile_picture_url || null,
        previewUrl: track.download_url || null,
        previewLink: track.on_platform_audio_preview_link || null,
      }];
    }) : [];
    res.json({ items });
  } catch (error) {
    next(error);
  }
});

router.get('/locations', async (req: any, res, next) => {
  try {
    const accountId = String(req.query.accountId || '');
    const query = String(req.query.q || '').trim();
    if (!accountId) return res.status(400).json({ error: 'Selecione uma conta do Instagram.' });
    if (query.length < 2 || query.length > 100) return res.status(400).json({ error: 'Digite de 2 a 100 caracteres para buscar um local.' });
    const account = await prisma.instagramAccount.findFirst({ where: { id: accountId, userId: req.user.id, isActive: true } });
    if (!account) return res.status(404).json({ error: 'A conta do Instagram selecionada não está ativa.' });
    if (isFacebookOnly(account)) return res.status(400).json({ error: 'A marcação de local é do Instagram. Esta empresa é só uma Página do Facebook.' });
    const token = await getDecryptedToken(account.id);
    res.json(await searchInstagramLocations(token, query));
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req: any, res, next) => {
  try {
    const post = await prisma.scheduledPost.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      include: {
        publishedPost: {
          select: {
            id: true,
            igMediaId: true,
            facebookPostId: true,
            threadsPostId: true,
            xPostId: true,
            youtubeVideoId: true,
            publishResults: true,
            igPermalink: true,
            publishedAt: true,
          },
        },
      },
    });
    if (!post) return res.status(404).json({ error: 'Post not found' });
    res.json({ ...post, mediaUrls: post.mediaUrls.map(normalizeMediaUrl) });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', async (req: any, res, next) => {
  try {
    const { caption, scheduledFor, status, platforms, threadsAccountId, xAccountId, youtubeAccountId, mediaUrls, mediaType, hashtags,
      isAiGenerated, instagramAudioId, instagramAudioTitle, instagramAudioArtist,
      instagramAudioVolume, instagramVideoVolume, advancedSettings, youtubeSettings, tiktokAccountId, tiktokSettings, threadsSettings } = req.body;
    const post = await prisma.scheduledPost.findFirst({
      where: { id: req.params.id, userId: req.user.id }
    });
    
    if (!post) return res.status(404).json({ error: 'Post not found' });

    if (!['DRAFT', 'SCHEDULED', 'FAILED'].includes(post.status)) return res.status(409).json({ error: 'Esta publicação não pode mais ser editada.' });
    if (status !== undefined && !['DRAFT', 'SCHEDULED'].includes(status)) return res.status(400).json({ error: 'Status de edição inválido.' });
    if (mediaUrls !== undefined && (!Array.isArray(mediaUrls) || mediaUrls.length > 10 || mediaUrls.some((url: unknown) => typeof url !== 'string' || !/^https?:\/\//.test(url)))) return res.status(400).json({ error: 'Mídias inválidas.' });
    if (mediaType !== undefined && !['IMAGE', 'CAROUSEL', 'REEL', 'STORY', 'TEXT'].includes(mediaType)) return res.status(400).json({ error: 'Formato inválido.' });
    if (caption !== undefined && (typeof caption !== 'string' || caption.length > 2200)) return res.status(400).json({ error: 'A legenda deve ter até 2200 caracteres.' });
    if (hashtags !== undefined && (!Array.isArray(hashtags) || hashtags.length > 30 || hashtags.some((tag: unknown) => typeof tag !== 'string' || tag.length > 100))) return res.status(400).json({ error: 'Hashtags inválidas.' });
    if (platforms !== undefined && (!Array.isArray(platforms) || !platforms.length)) return res.status(400).json({ error: 'Selecione ao menos uma rede.' });
    if (isAiGenerated !== undefined && typeof isAiGenerated !== 'boolean') return res.status(400).json({ error: 'A opção de conteúdo gerado por IA é inválida.' });

    const nextPlatforms = Array.isArray(platforms) && platforms.length ? platforms : post.platforms;
    const unsupportedPlatform = nextPlatforms.find((platform: unknown) => !SUPPORTED_PLATFORMS.includes(String(platform)));
    if (unsupportedPlatform) return res.status(400).json({ error: `Plataforma não suportada: ${unsupportedPlatform}` });

    if (nextPlatforms.includes('X')) {
      const nextXAccountId = xAccountId === undefined ? post.xAccountId : xAccountId;
      const xAccount = nextXAccountId
        ? await prisma.xAccount.findFirst({ where: { id: nextXAccountId, userId: req.user.id, isActive: true } })
        : null;
      if (!xAccount) return res.status(400).json({ error: 'Conecte uma conta do X antes de selecionar essa plataforma.' });
      assertSameWorkspace(post.accountId, [{ network: 'X', account: xAccount }]);
    }
    if (nextPlatforms.includes('YOUTUBE')) {
      const nextYouTubeAccountId = youtubeAccountId === undefined ? post.youtubeAccountId : youtubeAccountId;
      const youtubeAccount = nextYouTubeAccountId
        ? await prisma.youTubeAccount.findFirst({ where: { id: nextYouTubeAccountId, userId: req.user.id, isActive: true } })
        : null;
      if (!youtubeAccount) return res.status(400).json({ error: 'Conecte um canal do YouTube antes de selecionar essa plataforma.' });
      assertSameWorkspace(post.accountId, [{ network: 'YOUTUBE', account: youtubeAccount }]);
    }
    const nextYouTubeSettings = youtubeSettings === undefined ? post.youtubeSettings : validateYouTubeSettings(youtubeSettings);
    if (nextPlatforms.includes('TIKTOK')) {
      const nextTikTokAccountId = tiktokAccountId === undefined ? post.tiktokAccountId : tiktokAccountId;
      const tiktokAccount = nextTikTokAccountId
        ? await prisma.tikTokAccount.findFirst({ where: { id: nextTikTokAccountId, userId: req.user.id, isActive: true } })
        : null;
      if (!tiktokAccount) return res.status(400).json({ error: 'Conecte um perfil do TikTok antes de selecionar essa plataforma.' });
      assertSameWorkspace(post.accountId, [{ network: 'TIKTOK', account: tiktokAccount }]);
    }
    const nextTikTokSettings = tiktokSettings === undefined ? post.tiktokSettings : validateTikTokSettings(tiktokSettings);
    const nextThreadsSettings = threadsSettings === undefined ? undefined : validateThreadsSettings(threadsSettings);
    if (nextPlatforms.includes('THREADS')) {
      const nextThreadsAccountId = threadsAccountId === undefined ? post.threadsAccountId : threadsAccountId;
      const threadsAccount = nextThreadsAccountId
        ? await prisma.threadsAccount.findFirst({ where: { id: nextThreadsAccountId, userId: req.user.id, isActive: true } })
        : null;
      if (!threadsAccount) return res.status(400).json({ error: 'Conecte uma conta do Threads antes de selecionar essa plataforma.' });
      assertSameWorkspace(post.accountId, [{ network: 'THREADS', account: threadsAccount }]);
    }
    if (nextPlatforms.includes('FACEBOOK')) {
      const account = await prisma.instagramAccount.findFirst({ where: { id: post.accountId, userId: req.user.id, isActive: true } });
      if (!account?.pageId) return res.status(400).json({ error: 'A conta selecionada não possui uma Página do Facebook vinculada.' });
    }
    if (nextPlatforms.includes('INSTAGRAM')) {
      const account = await prisma.instagramAccount.findFirst({ where: { id: post.accountId, userId: req.user.id }, select: { igUserId: true } });
      if (isFacebookOnly(account)) return res.status(400).json({ error: FACEBOOK_ONLY_POST_MESSAGE });
    }
    const nextMediaType = mediaType || post.mediaType;
    const nextMediaUrls = mediaUrls ?? post.mediaUrls;
    const nextCaption = caption ?? post.caption;
    const nextAdvancedSettings = advancedSettings === undefined ? undefined
      : validateInstagramAdvancedSettings(advancedSettings, nextMediaType, nextMediaUrls.length);
    // A format/media change must not leave stored options Instagram would reject.
    if (advancedSettings === undefined && post.advancedSettings && (mediaType !== undefined || mediaUrls !== undefined)) {
      validateInstagramAdvancedSettings(post.advancedSettings, nextMediaType, nextMediaUrls.length);
    }
    if (nextAdvancedSettings) {
      const hasInstagramAdvancedSettings = hasInstagramAdvancedOptions(nextAdvancedSettings);
      if (hasInstagramAdvancedSettings && !nextPlatforms.includes('INSTAGRAM')) {
        return res.status(400).json({ error: 'As configurações avançadas selecionadas valem para publicações no Instagram.' });
      }
    }
    const nextIsAiGenerated = isAiGenerated === undefined ? post.isAiGenerated : isAiGenerated;
    if (nextIsAiGenerated && !nextPlatforms.includes('INSTAGRAM')) return res.status(400).json({ error: 'A identificação de conteúdo gerado por IA está disponível para publicações no Instagram.' });
    const nextAudioId = instagramAudioId === undefined ? post.instagramAudioId : instagramAudioId === null || instagramAudioId === '' ? null
      : typeof instagramAudioId === 'string' && /^\d{1,30}$/.test(instagramAudioId) ? instagramAudioId : undefined;
    if (nextAudioId === undefined) return res.status(400).json({ error: 'Escolha uma faixa de áudio válida do Instagram.' });
    if (nextAudioId && (nextMediaType !== 'REEL' || !nextPlatforms.includes('INSTAGRAM'))) return res.status(400).json({ error: 'A música da biblioteca do Instagram só pode ser adicionada a um Reel do Instagram.' });
    const validVolume = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 100;
    const nextAudioVolume = instagramAudioVolume === undefined ? post.instagramAudioVolume : instagramAudioVolume;
    const nextVideoVolume = instagramVideoVolume === undefined ? post.instagramVideoVolume : instagramVideoVolume;
    if (nextAudioId && ((nextAudioVolume !== null && !validVolume(nextAudioVolume)) || (nextVideoVolume !== null && !validVolume(nextVideoVolume)))) {
      return res.status(400).json({ error: 'Os volumes do áudio precisam ficar entre 0 e 100.' });
    }
    if (nextAudioId && ((instagramAudioTitle !== undefined && instagramAudioTitle !== null && (typeof instagramAudioTitle !== 'string' || instagramAudioTitle.length > 200))
      || (instagramAudioArtist !== undefined && instagramAudioArtist !== null && (typeof instagramAudioArtist !== 'string' || instagramAudioArtist.length > 200)))) {
      return res.status(400).json({ error: 'Os dados da faixa de áudio são inválidos.' });
    }
    const nextXError = xRuleError(nextPlatforms, nextCaption, nextMediaUrls.length);
    if (nextXError) return res.status(400).json({ error: nextXError });
    if (nextMediaType === 'TEXT' && (!nextPlatforms.every((platform: string) => TEXT_PLATFORMS.includes(platform)) || nextMediaUrls.length > 0 || !String(nextCaption || '').trim() || [...String(nextCaption)].length > textLimitFor(nextPlatforms))) {
      return res.status(400).json({ error: `Post de texto exige somente Threads e/ou X, sem mídia e com até ${textLimitFor(nextPlatforms)} caracteres.` });
    }
    if ((mediaType || post.mediaType) === 'STORY' && nextPlatforms.some((platform: string) => platform !== 'INSTAGRAM')) {
      return res.status(400).json({ error: 'Stories só podem ser publicados pelo Instagram nesta versão da API.' });
    }

    const nextDate = scheduledFor ? new Date(scheduledFor) : post.scheduledFor;
    if (Number.isNaN(nextDate.getTime())) return res.status(400).json({ error: 'Data de publicação inválida.' });
    if ((status || post.status) === 'SCHEDULED') {
      if (nextDate <= new Date()) return res.status(400).json({ error: 'Escolha uma data futura.' });
      assertPostReady({ ...post, caption: nextCaption, mediaType: nextMediaType, mediaUrls: nextMediaUrls, platforms: nextPlatforms, youtubeSettings: nextYouTubeSettings, tiktokSettings: nextTikTokSettings });
    }

    if (post.status === 'SCHEDULED' && (status === 'DRAFT' || scheduledFor)) {
      await cancelScheduledPost(post.id);
    }

    const updatedPost = await prisma.scheduledPost.update({
      // Do not overwrite a worker claim or a concurrent editor.
      where: { id: post.id, status: post.status, updatedAt: post.updatedAt },
      data: {
        caption,
        mediaUrls,
        mediaType,
        hashtags,
        isAiGenerated: isAiGenerated === undefined ? undefined : nextIsAiGenerated,
        instagramAudioId: instagramAudioId === undefined ? undefined : nextAudioId,
        instagramAudioTitle: nextAudioId ? (instagramAudioTitle === undefined ? undefined : instagramAudioTitle) : null,
        instagramAudioArtist: nextAudioId ? (instagramAudioArtist === undefined ? undefined : instagramAudioArtist) : null,
        instagramAudioVolume: nextAudioId ? nextAudioVolume ?? 80 : null,
        instagramVideoVolume: nextAudioId ? nextVideoVolume ?? 60 : null,
        advancedSettings: nextAdvancedSettings as any,
        scheduledFor: scheduledFor ? nextDate : undefined,
        status,
        platforms: Array.isArray(platforms) && platforms.length ? nextPlatforms : undefined,
        threadsAccountId: threadsAccountId === null ? null : threadsAccountId || undefined,
        xAccountId: xAccountId === null ? null : xAccountId || undefined,
        youtubeAccountId: youtubeAccountId === null ? null : youtubeAccountId || undefined,
        youtubeSettings: youtubeSettings === undefined ? undefined : (nextYouTubeSettings ?? Prisma.DbNull) as any,
        tiktokAccountId: tiktokAccountId === null ? null : tiktokAccountId || undefined,
        tiktokSettings: tiktokSettings === undefined ? undefined : (nextTikTokSettings ?? Prisma.DbNull) as any,
        threadsSettings: threadsSettings === undefined ? undefined : (nextThreadsSettings ?? Prisma.DbNull) as any,
      }
    }).catch((error) => {
      if (error?.code === 'P2025') throw new ConflictError('Esta publicação mudou ou já está sendo enviada. Atualize a tela antes de editar.');
      throw error;
    });

    if (updatedPost.status === 'SCHEDULED') {
      await schedulePost(updatedPost.id, updatedPost.scheduledFor);
    }

    res.json(updatedPost);
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req: any, res, next) => {
  try {
    const post = await prisma.scheduledPost.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      include: { publishedPost: true }
    });
    
    if (!post) return res.status(404).json({ error: 'Post not found' });

    if (post.status === 'SCHEDULED') {
      await cancelScheduledPost(post.id);
    }

    const warnings: string[] = [];
    if (post.publishedPost?.igMediaId) {
      warnings.push('O post do Instagram não foi removido do perfil: a API oficial não permite excluir mídia publicada. Exclua-o no Instagram.');
    }
    if (post.publishedPost?.facebookPostId) {
      try {
        await deleteFacebookPost(post.publishedPost.facebookPostId, post.accountId);
      } catch (error) {
        console.error(`Could not delete Facebook post ${post.publishedPost.facebookPostId}:`, error);
        warnings.push('O post do Facebook pode continuar na Página; a Meta recusou a exclusão. Confira permissões e remova-o na Página se necessário.');
      }
    }
    if (post.publishedPost?.threadsPostId) {
      if (!post.threadsAccountId) {
        warnings.push('O post do Threads pode continuar no perfil; não foi possível localizar a conta conectada.');
      } else {
        try {
          await deleteThreadsPost(post.publishedPost.threadsPostId, post.threadsAccountId);
        } catch (error) {
          console.error(`Could not delete Threads post ${post.publishedPost.threadsPostId}:`, error);
          warnings.push('O post do Threads pode continuar no perfil; a plataforma não autorizou a exclusão. Confira o post e remova-o diretamente no Threads se necessário.');
        }
      }
    }

    if (post.publishedPost?.xPostId) {
      if (!post.xAccountId) {
        warnings.push('O post do X pode continuar no perfil; não foi possível localizar a conta conectada.');
      } else {
        try {
          const owner = await prisma.xAccount.findFirst({ where: { id: post.xAccountId, userId: req.user.id, isActive: true } });
          if (!owner) throw new Error('not owner');
          await deleteXPost(post.publishedPost.xPostId, post.xAccountId);
        } catch {
          warnings.push('O post do X pode continuar no perfil; o X não autorizou a exclusão. Remova-o diretamente no X se necessário.');
        }
      }
    }

    if (post.publishedPost?.tiktokPublishId) {
      warnings.push('O vídeo do TikTok continua no perfil: a API do TikTok não permite apagar publicações. Exclua-o no aplicativo do TikTok.');
    }
    if (post.publishedPost?.youtubeVideoId) {
      // Deleting a video is permanent, so it only happens when the user explicitly asked for it.
      if (req.query.youtube !== 'delete') {
        warnings.push('O vídeo do YouTube continua no canal. Para apagá-lo também, exclua escolhendo apagar o vídeo no YouTube, ou remova-o no YouTube Studio.');
      } else if (!post.youtubeAccountId) {
        warnings.push('O vídeo do YouTube pode continuar no canal; não foi possível localizar o canal conectado. Remova-o no YouTube Studio.');
      } else {
        try {
          const owner = await prisma.youTubeAccount.findFirst({ where: { id: post.youtubeAccountId, userId: req.user.id, isActive: true } });
          if (!owner) throw new Error('Canal do YouTube não encontrado ou desconectado.');
          await deleteYouTubeVideo(owner.id, post.publishedPost.youtubeVideoId);
        } catch (error) {
          warnings.push(`O vídeo do YouTube não foi apagado: ${error instanceof Error ? error.message : 'erro desconhecido'} Remova-o no YouTube Studio se necessário.`);
        }
      }
    }

    const uploadRoot = path.resolve(process.cwd(), env.MEDIA_UPLOAD_DIR);
    const publicBase = publicMediaBase();
    const uploadedFiles = post.mediaUrls
      .map(normalizeMediaUrl)
      .filter((url) => typeof url === 'string' && url.startsWith(`${publicBase}/`))
      .map((url) => {
        const filename = decodeURIComponent(url.slice(publicBase.length + 1)).split(/[?#]/)[0];
        if (!filename || filename.includes('/') || filename.includes('\\')) return null;
        return path.resolve(uploadRoot, filename);
      })
      .filter((filePath): filePath is string => {
        if (!filePath) return false;
        return filePath.startsWith(`${uploadRoot}${path.sep}`);
      });

    await prisma.$transaction(async (tx) => {
      await tx.scheduledPost.delete({ where: { id: post.id } });
      if (post.publishedPostId) {
        await tx.publishedPost.deleteMany({ where: { id: post.publishedPostId } });
      }
    });
    // Duplicated posts share the same files; keep any file another post still uses.
    const legacyBase = env.MEDIA_PUBLIC_URL.replace(/\/$/, '');
    const candidateUrls = uploadedFiles.flatMap((filePath) => {
      const name = path.basename(filePath);
      return [`${publicBase}/${name}`, `${legacyBase}/${name}`];
    });
    const stillUsed = candidateUrls.length
      ? await prisma.scheduledPost.findMany({ where: { mediaUrls: { hasSome: candidateUrls } }, select: { mediaUrls: true } })
      : [];
    const usedNames = new Set(stillUsed.flatMap((other) => other.mediaUrls.map((url) => path.basename(url.split(/[?#]/)[0]))));
    const unusedFiles = uploadedFiles.filter(file => !usedNames.has(path.basename(file)));
    await Promise.all(unusedFiles.flatMap(file => /\.(png|webp)$/i.test(file)
      ? [file, file + '.feed.jpg', file + '.story.jpg'] : [file]).map(async (filePath) => {
      try { await fs.promises.unlink(filePath); } catch (error: any) {
        if (error?.code !== 'ENOENT') console.error(`Could not remove uploaded file ${filePath}:`, error);
      }
    }));
    res.json({ message: 'Post deleted', warnings });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/publish', async (req: any, res, next) => {
  try {
    const post = await prisma.scheduledPost.findFirst({
      where: { id: req.params.id, userId: req.user.id }
    });
    
    if (!post) return res.status(404).json({ error: 'Post not found' });

    if (post.status === 'SCHEDULED') {
      await cancelScheduledPost(post.id);
    }

    const published = await publishPost(post.id);
    if (!published) {
      const waiting = await prisma.scheduledPost.findFirst({ where: { id: post.id, userId: req.user.id, status: 'PROCESSING' }, select: { errorMessage: true } });
      if (waiting) return res.status(202).json({ pending: true, message: waiting.errorMessage });
      return res.status(409).json({ error: 'Esta publicação não foi processada. Atualize o calendário e confira o estado antes de tentar novamente.' });
    }
    const latestState = await prisma.scheduledPost.findFirst({
      where: { id: post.id, userId: req.user.id },
      select: { platforms: true, errorMessage: true },
    });
    const publishResults = (published?.publishResults || {}) as Record<string, unknown>;
    const succeeded = Object.keys(publishResults);
    const warnings = Object.entries(publishResults).flatMap(([platform, value]) => {
      if (!value || typeof value !== 'object' || !Array.isArray((value as any).advancedWarnings)) return [];
      return (value as any).advancedWarnings
        .filter((message: unknown): message is string => typeof message === 'string')
        .map((message: string) => ({ platform, message: publicMetaMessage(message) }));
    });
    const failures = (latestState?.errorMessage || '')
      .split(' | ')
      .map((entry) => {
        const separator = entry.indexOf(':');
        return separator > 0
          ? { platform: entry.slice(0, separator).trim(), message: entry.slice(separator + 1).trim() }
          : null;
      })
      .filter((entry): entry is { platform: string; message: string } => Boolean(entry));
    const failedPlatforms = (latestState?.platforms || []).filter((platform) => !succeeded.includes(platform));
    res.json({
      ...published,
      publishSummary: {
        succeeded,
        failed: failedPlatforms.map((platform) => ({
          platform,
          message: publicMetaMessage(failures.find((failure) => failure.platform.toUpperCase() === platform)?.message || 'Não foi possível publicar nesta rede.'),
        })),
        warnings,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Imports media that already lives on the web (an AI-generated image URL, a
// CDN asset) into the public upload storage Meta and Threads download from.
router.post('/import-url', async (req: any, res, next) => {
  try {
    const raw = Array.isArray(req.body?.urls) ? req.body.urls : req.body?.url !== undefined ? [req.body.url] : [];
    if (!raw.length || raw.length > 10 || raw.some((url: unknown) => typeof url !== 'string')) {
      return res.status(400).json({ error: 'Envie de 1 a 10 URLs de mídia.' });
    }
    const items: ImportedMedia[] = [];
    const errors: { sourceUrl: string; message: string }[] = [];
    // Sequential downloads keep memory, bandwidth and disk use bounded.
    for (const sourceUrl of raw as string[]) {
      try {
        items.push(await importMediaFromUrl(sourceUrl));
      } catch (error) {
        if (!(error instanceof AppError)) console.error('Media import failed unexpectedly:', error);
        errors.push({ sourceUrl, message: error instanceof AppError ? error.message : 'Não foi possível importar esta mídia.' });
      }
    }
    if (!items.length) return res.status(400).json({ error: errors[0]?.message || 'Nenhuma mídia foi importada.', errors });
    res.status(201).json({ urls: items.map((item) => item.url), items, errors });
  } catch (error) {
    next(error);
  }
});

const handleUpload = (req: any, res: any, next: any, onUrls?: (urls: string[]) => Promise<void> | void) => {
  upload.array('files')(req, res, async (uploadError) => {
    if (uploadError) { res.status(400).json({ error: `Envie até 10 arquivos ${SUPPORTED_MEDIA_DESCRIPTION}, de no máximo 300 MB cada.` }); return; }
    const files: Express.Multer.File[] = Array.isArray(req.files) ? req.files : [];
    const paths = new Set(files.map((file) => file.path));
    try {
      if (!files.length) { res.status(400).json({ error: 'Nenhum arquivo foi enviado.' }); return; }
      const detected = await Promise.all(files.map(async (file) => {
        const handle = await fs.promises.open(file.path, 'r');
        try {
          const head = Buffer.alloc(16);
          const { bytesRead } = await handle.read(head, 0, 16, 0);
          const media = detectMediaSignature(head.subarray(0, bytesRead));
          if (!media) throw new AppError(`Arquivo inválido. Use ${SUPPORTED_MEDIA_DESCRIPTION}.`, 400);
          return media;
        } finally { await handle.close(); }
      }));
      const urls: string[] = [];
      for (const [index, file] of files.entries()) {
        const filename = `${Date.now()}-${crypto.randomUUID()}${detected[index].extension}`;
        const target = path.resolve(process.cwd(), env.MEDIA_UPLOAD_DIR, filename);
        await fs.promises.rename(file.path, target);
        paths.delete(file.path); paths.add(target);
        urls.push(`${publicMediaBase()}/${filename}`);
      }
      paths.clear();
      if (onUrls) { await onUrls(urls); return; }
      res.json({ urls });
    } catch (error) { next(error); }
    finally { await Promise.all([...paths].map((file) => fs.promises.unlink(file).catch(() => undefined))); }
  });
};

router.post('/upload', (req, res, next) => handleUpload(req, res, next));

// Short-lived link the MCP hands to Claude so a sandbox can send a generated file
// with curl, without pasting megabytes of base64 into a tool call.
router.post('/upload-link', (req: any, res) => {
  const link = createUploadLink(req.user.id);
  res.status(201).json(link);
});

router.get('/upload-link/media', (req: any, res) => {
  const token = String(req.query.uploadUrl || '').split('/drop/').pop()!.split(/[?#]/)[0];
  if (verifyUploadToken(token, { allowExpired: true }) !== req.user.id) {
    res.status(404).json({ error: 'Link de envio não encontrado. Use o uploadUrl exato devolvido por create_media_upload_link.' });
    return;
  }
  const batch = readDrop(token);
  res.json({ urls: batch.map((item) => item.url), items: batch });
});

export default router;
