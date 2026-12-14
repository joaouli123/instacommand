import { getPrisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { graphGet, graphGetAll } from '../../utils/instagram-api';

import crypto from 'crypto';
import { AppError } from '../../utils/errors';
import { createSecretCipher } from '../../utils/secret-cipher';

const prisma = getPrisma();

const { encrypt, decrypt } = createSecretCipher(env.ENCRYPTION_KEY, env.ENCRYPTION_KEY_PREVIOUS);

/** Shared with other integrations (X) that store tokens the same way. */
export const encryptSecret = (text: string) => encrypt(text);
export const decryptSecret = (text: string) => decrypt(text);

/**
 * Shows that a secret is saved without revealing it: the first characters of
 * long values followed by asterisks. Only used for the user's own secrets,
 * never for keys that belong to the platform.
 */
export const maskSecret = (value?: string | null): string | null => {
  const secret = value?.trim();
  if (!secret) return null;
  const visible = secret.length >= 16 ? 4 : secret.length >= 10 ? 2 : 0;
  return `${secret.slice(0, visible)}${'*'.repeat(12)}`;
};

type MetaCredentials = {
  appId: string;
  appSecret: string;
  clientToken: string;
};

const getMetaCredentials = async (userId?: string): Promise<MetaCredentials> => {
  const user = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { metaAppId: true, metaAppSecret: true, metaClientToken: true },
      })
    : null;

  // In SaaS mode the platform-owned app must be used consistently for every
  // workspace. Never combine an app ID from one source with another app's secret.
  const platformCredentialsConfigured = Boolean(env.FB_APP_ID || env.FB_APP_SECRET);
  return platformCredentialsConfigured
    ? { appId: env.FB_APP_ID || '', appSecret: env.FB_APP_SECRET || '', clientToken: '' }
    : {
        appId: user?.metaAppId || '',
        appSecret: user?.metaAppSecret ? decrypt(user.metaAppSecret) : '',
        clientToken: user?.metaClientToken ? decrypt(user.metaClientToken) : '',
      };
};

export type AiCredentials = {
  apiKey: string;
  model: string;
  source: 'workspace' | 'server' | 'openai-compatible' | 'none';
};

export const getAiCredentials = async (userId?: string): Promise<AiCredentials> => {
  const user = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { geminiApiKey: true, geminiModel: true },
      })
    : null;
  const workspaceKey = user?.geminiApiKey ? decrypt(user.geminiApiKey) : '';
  const serverKey = env.GEMINI_API_KEY || '';
  return {
    apiKey: workspaceKey || serverKey,
    model: user?.geminiModel?.trim() || env.GEMINI_MODEL,
    source: workspaceKey ? 'workspace' : serverKey ? 'server' : env.AI_API_KEY ? 'openai-compatible' : 'none',
  };
};

export const getAiCredentialStatus = async (userId: string) => {
  const credentials = await getAiCredentials(userId);
  return {
    apiKeyConfigured: Boolean(credentials.apiKey),
    apiKeyPreview: credentials.source === 'workspace' ? maskSecret(credentials.apiKey) : null,
    model: credentials.model,
    source: credentials.source,
  };
};

export const saveAiCredentials = async (userId: string, values: { apiKey?: string; model?: string }) => {
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { geminiApiKey: true, geminiModel: true },
  });
  const model = values.model?.trim() || current?.geminiModel || env.GEMINI_MODEL;
  await prisma.user.update({
    where: { id: userId },
    data: {
      geminiModel: model,
      ...(values.apiKey?.trim()
        ? { geminiApiKey: encrypt(values.apiKey.trim()) }
        : current?.geminiApiKey
          ? {}
          : { geminiApiKey: null }),
    },
  });
  return getAiCredentialStatus(userId);
};

export const getThreadsCredentials = async (userId?: string): Promise<MetaCredentials> => {
  const user = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { threadsAppId: true, threadsAppSecret: true },
      })
    : null;
  // Threads can be a distinct Meta app (as it is in this deployment). Never
  // silently send users to the Facebook app or mix credential sources.
  const platformCredentialsConfigured = Boolean(process.env.THREADS_APP_ID && process.env.THREADS_APP_SECRET);
  return platformCredentialsConfigured
    ? {
        appId: process.env.THREADS_APP_ID || '',
        appSecret: process.env.THREADS_APP_SECRET || '',
        clientToken: '',
      }
    : {
        appId: user?.threadsAppId || '',
        appSecret: user?.threadsAppSecret ? decrypt(user.threadsAppSecret) : '',
        clientToken: '',
      };
};

const threadsApiRequest = async (path: string, options: RequestInit = {}) => {
  const response = await fetch(`https://graph.threads.net${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(30_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) {
    throw new Error(data?.error?.message || `Threads API request failed with status ${response.status}`);
  }
  return data;
};

export const getMetaCredentialStatus = async (userId: string) => {
  const credentials = await getMetaCredentials(userId);
  const workspaceOwned = !(env.FB_APP_ID || env.FB_APP_SECRET);
  return {
    appId: credentials.appId,
    appIdConfigured: Boolean(credentials.appId),
    appSecretConfigured: Boolean(credentials.appSecret),
    clientTokenConfigured: Boolean(credentials.clientToken),
    appSecretPreview: workspaceOwned ? maskSecret(credentials.appSecret) : null,
    clientTokenPreview: workspaceOwned ? maskSecret(credentials.clientToken) : null,
  };
};

export const saveMetaCredentials = async (userId: string, values: { appId: string; appSecret?: string; clientToken?: string }) => {
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { metaAppSecret: true, metaClientToken: true },
  });

  await prisma.user.update({
    where: { id: userId },
    data: {
      metaAppId: values.appId.trim(),
      ...(values.appSecret?.trim()
        ? { metaAppSecret: encrypt(values.appSecret.trim()) }
        : current?.metaAppSecret
          ? {}
          : { metaAppSecret: null }),
      ...(values.clientToken?.trim()
        ? { metaClientToken: encrypt(values.clientToken.trim()) }
        : current?.metaClientToken
          ? {}
          : { metaClientToken: null }),
    },
  });

  return getMetaCredentialStatus(userId);
};

export const getThreadsCredentialStatus = async (userId: string) => {
  const credentials = await getThreadsCredentials(userId);
  const platformConfigured = Boolean(process.env.THREADS_APP_ID && process.env.THREADS_APP_SECRET);
  const platformPartiallyConfigured = Boolean(process.env.THREADS_APP_ID) !== Boolean(process.env.THREADS_APP_SECRET);
  return {
    appId: credentials.appId,
    appIdConfigured: Boolean(credentials.appId),
    appSecretConfigured: Boolean(credentials.appSecret),
    appSecretPreview: platformConfigured ? null : maskSecret(credentials.appSecret),
    platformConfigured,
    platformPartiallyConfigured,
    credentialSource: platformConfigured ? 'platform' : credentials.appId && credentials.appSecret ? 'workspace' : 'missing',
  };
};

export const saveThreadsCredentials = async (userId: string, values: { appId: string; appSecret?: string }) => {
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { threadsAppSecret: true },
  });

  await prisma.user.update({
    where: { id: userId },
    data: {
      threadsAppId: values.appId.trim(),
      ...(values.appSecret?.trim()
        ? { threadsAppSecret: encrypt(values.appSecret.trim()) }
        : current?.threadsAppSecret
          ? {}
          : { threadsAppSecret: null }),
    },
  });

  return getThreadsCredentialStatus(userId);
};

export const getOAuthUrl = async (userId: string, state?: string) => {
  const credentials = await getMetaCredentials(userId);
  if (!credentials.appId || !credentials.appSecret) {
    throw new Error('Meta App não configurado. Defina META_APP_ID e META_APP_SECRET no ambiente.');
  }

  const params = new URLSearchParams({
    client_id: credentials.appId,
    redirect_uri: env.FB_REDIRECT_URI,
    response_type: 'code',
    ...(env.FB_LOGIN_CONFIG_ID
      ? {
          // Login for Business configurations own the permissions and asset
          // selection. Sending scope alongside config_id can make Meta render
          // an empty dialog or reject the request before the callback.
          config_id: env.FB_LOGIN_CONFIG_ID,
          override_default_response_type: 'true',
        }
      : { scope: env.FB_OAUTH_SCOPES }),
    ...(state ? { state } : {}),
  });

  return `https://${env.FB_OAUTH_HOST}/${env.META_GRAPH_API_VERSION}/dialog/oauth?${params.toString()}`;
};

export const handleOAuthCallback = async (code: string, userId: string) => {
  const credentials = await getMetaCredentials(userId);

  // Exchange code for short-lived token
  const tokenParams = new URLSearchParams({
    client_id: credentials.appId,
    redirect_uri: env.FB_REDIRECT_URI,
    client_secret: credentials.appSecret,
    code,
  });
  const tokenUrl = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/oauth/access_token?${tokenParams.toString()}`;
  const tokenResponse = await fetch(tokenUrl).then((res) => res.json());

  if (tokenResponse.error) {
    throw new Error(tokenResponse.error.message);
  }

  // Get long-lived token
  const longLivedParams = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: credentials.appId,
    client_secret: credentials.appSecret,
    fb_exchange_token: tokenResponse.access_token,
  });
  const longLivedUrl = `https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/oauth/access_token?${longLivedParams.toString()}`;
  const longLivedResponse = await fetch(longLivedUrl).then((res) => res.json());
  const userToken = longLivedResponse.access_token || tokenResponse.access_token;

  // Meta paginates this endpoint. Follow every page so a customer can connect
  // all eligible Instagram profiles in one authorization flow.
  let pageFailure: unknown;
  const pages = await graphGetAll<{ id: string; name: string; access_token?: string }>(
    '/me/accounts',
    userToken,
    { fields: 'id,name,access_token', limit: 100 },
    20,
  ).catch(error => { pageFailure = error; return []; });

  const connectedAccounts: any[] = [];
  let ownershipConflicts = 0;

  // Business Login can return the Instagram asset directly from the
  // selected Business Portfolio without exposing the Page -> Instagram edge
  // through /me/accounts. Discover both shapes so the account is not lost
  // after Meta confirms the connection.
  const businessInstagramAccounts: Array<{
    id: string;
    username?: string;
    name?: string;
    profile_picture_url?: string;
    biography?: string;
    followers_count?: number;
    follows_count?: number;
    media_count?: number;
  }> = [];
  const businessPages: Array<{ id: string; name?: string; access_token?: string }> = [];

  try {
    const businesses = await graphGetAll<{ id: string; name?: string }>(
      '/me/businesses',
      userToken,
      { fields: 'id,name', limit: 100 },
      20,
    ).catch(() => []); // Granular grants can still identify the selected assets.

    const businessIds = new Set(businesses.map((business) => business.id));
    const granularInstagramIds = new Set<string>();

    // Login for Business can scope the selected portfolio in the token's
    // granular permissions without returning it from /me/businesses. The
    // app token is used only to inspect the user token; it is never stored.
    try {
      const appAccessToken = `${credentials.appId}|${credentials.appSecret}`;
      const debugToken = await graphGet('/debug_token', appAccessToken, {
        input_token: userToken,
      });
      for (const scope of debugToken.data?.granular_scopes || []) {
        const targetIds = (scope.target_ids || []).map((targetId: unknown) => String(targetId));
        if (scope.scope === 'business_management') {
          targetIds.forEach((targetId: string) => businessIds.add(targetId));
        }
        if (['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].includes(scope.scope)) {
          for (const id of targetIds) {
            if (/^\d+$/.test(id)) businessPages.push({ id });
          }
        }
        if (['instagram_basic', 'instagram_content_publish'].includes(scope.scope)) {
          targetIds.forEach((targetId: string) => granularInstagramIds.add(targetId));
        }
      }
    } catch (error) {
      console.warn('Meta token scope discovery skipped:', error instanceof Error ? error.message : 'unknown error');
    }

    console.info('Meta granular asset targets:', {
      businessIds: [...businessIds],
      instagramIds: [...granularInstagramIds],
    });

    for (const instagramId of granularInstagramIds) {
      try {
        const profile = await graphGet(`/${instagramId}`, userToken, {
          fields: 'id,username,name,profile_picture_url,biography,followers_count,follows_count,media_count',
        });
        businessInstagramAccounts.push(profile);
      } catch (error) {
        console.warn('Meta granular Instagram discovery skipped:', {
          instagramId,
          message: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }

    for (const businessId of businessIds) {
      // Login for Business can share an Instagram asset with the app without
      // making that asset owned by the selected portfolio. Query both the
      // business-owned edge and the broader business-access edge; otherwise
      // Meta can show a successful asset-sharing screen while the callback
      // only discovers unrelated Pages returned by /me/accounts.
      for (const edge of ['owned_instagram_accounts', 'instagram_accounts']) {
        try {
          const accessibleInstagramAccounts = await graphGetAll<typeof businessInstagramAccounts[number]>(
            `/${businessId}/${edge}`,
            userToken,
            {
              fields: 'id,username,name,profile_picture_url,biography,followers_count,follows_count,media_count',
              limit: 100,
            },
            20,
          );
          businessInstagramAccounts.push(...accessibleInstagramAccounts);
        } catch (error) {
          // A portfolio may only grant one of these edges. Keep discovering
          // its other shared assets and the Page-based relationship.
          console.warn('Meta portfolio Instagram discovery skipped:', {
            businessId,
            edge,
            message: error instanceof Error ? error.message : 'unknown error',
          });
        }
      }

      // A Page shared with the selected portfolio may not be returned by
      // /me/accounts. Discover portfolio-owned and client Pages as well so we
      // can restore the verified Page -> Instagram relationship and its Page
      // token when Meta exposes those assets through Business Login.
      for (const edge of ['owned_pages', 'client_pages']) {
        try {
          const accessiblePages = await graphGetAll<typeof businessPages[number]>(
            `/${businessId}/${edge}`,
            userToken,
            { fields: 'id,name', limit: 100 },
            20,
          );
          businessPages.push(...accessiblePages);
        } catch (error) {
          console.warn('Meta portfolio Page discovery skipped:', {
            businessId,
            edge,
            message: error instanceof Error ? error.message : 'unknown error',
          });
        }
      }
    }

    // The same profile can be returned by granular scopes and one or both
    // business edges. Deduplicate before persistence so one authorization
    // cannot overwrite a verified Page relationship with an unlinked copy.
    const uniqueInstagramAccounts = new Map<string, typeof businessInstagramAccounts[number]>();
    for (const account of businessInstagramAccounts) {
      const previous = uniqueInstagramAccounts.get(account.id);
      if (!previous || (!previous.username && account.username)) uniqueInstagramAccounts.set(account.id, account);
    }
    businessInstagramAccounts.splice(0, businessInstagramAccounts.length, ...uniqueInstagramAccounts.values());
  } catch (error) {
    console.warn('Meta portfolio discovery skipped:', error instanceof Error ? error.message : 'unknown error');
  }

  console.info('Meta OAuth assets discovered:', {
    pages: pages.length,
    portfolioInstagramAccounts: businessInstagramAccounts.length,
  });

  const saveInstagramAccount = async (
    igId: string,
    profileData: any,
    page: { id: string; name?: string } | null,
    accessToken: string,
  ) => {
    const encryptedToken = encrypt(accessToken);

    const existingAccount = await prisma.instagramAccount.findUnique({
      where: { igUserId: igId },
      select: { userId: true, isActive: true, pageId: true },
    });
    if (existingAccount && existingAccount.userId !== userId) {
      // One account owned by another customer must not block the rest of
      // the accounts returned by the same Meta authorization.
      ownershipConflicts += 1;
      return;
    }

    // Meta can return previously shared assets as well as the current selection.
    // Refreshing one profile must not reactivate another profile that the owner
    // disconnected or left pending. Require an explicit in-app choice for those
    // existing inactive rows; new profiles and active connections stay seamless.
    const needsSelection = existingAccount?.isActive === false;
    // A partial portfolio response must not erase an existing Page or its token.
    const preservePage = !page && Boolean(existingAccount?.pageId);
    const account = await prisma.instagramAccount.upsert({
      where: { igUserId: igId },
      update: {
        igUsername: profileData.username,
        igName: profileData.name,
        igProfilePicUrl: profileData.profile_picture_url,
        igBio: profileData.biography,
        igFollowersCount: profileData.followers_count,
        igFollowsCount: profileData.follows_count,
        igMediaCount: profileData.media_count,
        pageId: preservePage ? undefined : page?.id || '',
        pageName: preservePage ? undefined : page?.name || null,
        pageAccessToken: preservePage ? undefined : encryptedToken,
        isActive: !needsSelection,
        selectionPending: needsSelection,
        userId,
      },
      create: {
        igUserId: igId,
        igUsername: profileData.username,
        igName: profileData.name,
        igProfilePicUrl: profileData.profile_picture_url,
        igBio: profileData.biography,
        igFollowersCount: profileData.followers_count,
        igFollowsCount: profileData.follows_count,
        igMediaCount: profileData.media_count,
        pageId: page?.id || '',
        pageName: page?.name || null,
        pageAccessToken: encryptedToken,
        userId,
        isActive: true,
        selectionPending: false,
      },
    });
    connectedAccounts.push(account);
  };

  const pagesById = new Map<string, { id: string; name?: string; access_token?: string }>();
  for (const page of [...pages, ...businessPages]) {
    const previous = pagesById.get(page.id);
    if (!previous || (!previous.access_token && page.access_token)) pagesById.set(page.id, page);
  }

  for (const discoveredPage of pagesById.values()) {
    let page = discoveredPage;
    let pageToken = page.access_token || userToken;
    if (!page.access_token) {
      try {
        const hydratedPage = await graphGet(`/${page.id}`, userToken, {
          fields: 'id,name,access_token',
        });
        page = { ...page, ...hydratedPage };
        pageToken = page.access_token || userToken;
      } catch {
        // The user token may still read the linked Instagram edge even when
        // Meta does not return a Page token for this shared Page.
      }
    }
    
    // Get linked Instagram Business Account
    const igData = await graphGet(`/${page.id}`, pageToken, {
      fields: 'instagram_business_account',
    }).catch(error => { pageFailure = error; return null; });

    if (igData?.instagram_business_account) {
      const igId = igData.instagram_business_account.id;
      
      // Get IG account details
      const profileData = await graphGet(`/${igId}`, pageToken, {
        fields: 'username,name,profile_picture_url,biography,followers_count,follows_count,media_count',
      }).catch(error => { pageFailure = error; return null; });
      if (!profileData?.username) continue;

      await saveInstagramAccount(igId, profileData, page, pageToken);
    }
  }

  const connectedInstagramIds = new Set(connectedAccounts.map((account: any) => account.igUserId));
  for (const portfolioAccount of businessInstagramAccounts) {
    if (connectedInstagramIds.has(portfolioAccount.id)) continue;

    const profileData = portfolioAccount.username
      ? portfolioAccount
      : await graphGet(`/${portfolioAccount.id}`, userToken, {
          fields: 'username,name,profile_picture_url,biography,followers_count,follows_count,media_count',
        });

    // Portfolio access proves access to the Instagram asset, not a Facebook
    // Page relationship. Preserve discovery without guessing a publishing
    // destination. Empty pageId is the existing schema's unlinked state.
    await saveInstagramAccount(portfolioAccount.id, profileData, null, userToken);
    connectedInstagramIds.add(portfolioAccount.id);
  }

  if (!connectedAccounts.length && ownershipConflicts > 0) {
    // Never transfer an existing customer's data implicitly during OAuth.
    // Distinguish an ownership conflict from a missing professional profile.
    throw new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
  }
  if (!connectedAccounts.length && pageFailure) throw pageFailure;
  return connectedAccounts;
};

export const getConnectedAccounts = async (userId: string) => {
  return prisma.instagramAccount.findMany({
    where: { userId, isActive: true },
    select: {
      id: true,
      igUserId: true,
      igUsername: true,
      igName: true,
      igProfilePicUrl: true,
      igBio: true,
      igFollowersCount: true,
      igFollowsCount: true,
      igMediaCount: true,
      pageId: true,
      pageName: true,
      isActive: true,
      connectedAt: true,
      lastSyncAt: true,
    },
  });
};

export const getPendingConnectedAccounts = async (userId: string) => {
  return prisma.instagramAccount.findMany({
    where: { userId, selectionPending: true },
    orderBy: { connectedAt: 'asc' },
    select: {
      id: true,
      igUserId: true,
      igUsername: true,
      igName: true,
      igProfilePicUrl: true,
      igBio: true,
      igFollowersCount: true,
      igFollowsCount: true,
      igMediaCount: true,
      pageId: true,
      pageName: true,
      isActive: true,
      connectedAt: true,
    },
  });
};

export const selectConnectedAccounts = async (userId: string, accountIds: string[]) => {
  const pending = await prisma.instagramAccount.findMany({
    where: { userId, selectionPending: true },
    select: { id: true },
  });
  const pendingIds = new Set(pending.map((account) => account.id));
  const selectedIds = [...new Set(accountIds)].filter((id) => pendingIds.has(id));

  await prisma.$transaction([
    prisma.instagramAccount.updateMany({
      where: { userId, selectionPending: true, id: { in: selectedIds } },
      data: { isActive: true, selectionPending: false },
    }),
    prisma.instagramAccount.updateMany({
      where: { userId, selectionPending: true, id: { notIn: selectedIds } },
      data: { isActive: false, selectionPending: false },
    }),
  ]);

  return getConnectedAccounts(userId);
};

export const disconnectAccount = async (accountId: string, userId: string) => {
  return prisma.instagramAccount.update({
    where: { id: accountId, userId },
    data: { isActive: false, selectionPending: false },
  });
};

export const getDecryptedToken = async (accountId: string) => {
  const account = await prisma.instagramAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) throw new Error('Account not found');
  return decrypt(account.pageAccessToken);
};

export const getInstagramGrantedPermissions = async (accountId: string): Promise<string[]> => {
  const account = await prisma.instagramAccount.findUnique({
    where: { id: accountId },
    select: { userId: true, pageAccessToken: true },
  });
  if (!account) throw new Error('Account not found');
  const credentials = await getMetaCredentials(account.userId);
  if (!credentials.appId || !credentials.appSecret) throw new Error('A configuração do aplicativo Meta não permite verificar as permissões desta conta.');
  const token = decrypt(account.pageAccessToken);
  const appAccessToken = `${credentials.appId}|${credentials.appSecret}`;
  const debug = await graphGet('/debug_token', appAccessToken, { input_token: token });
  if (debug.data?.is_valid !== true) throw new Error('A autorização da conta não é mais válida. Reconecte a conta para continuar.');
  return Array.isArray(debug.data?.scopes) ? debug.data.scopes.filter((scope: unknown): scope is string => typeof scope === 'string') : [];
};

export const getThreadsOAuthUrl = async (userId: string, state?: string) => {
  const credentials = await getThreadsCredentials(userId);
  if (!credentials.appId || !credentials.appSecret) {
    throw new AppError('THREADS_OAUTH_NOT_CONFIGURED', 503);
  }

  const params = new URLSearchParams({
    client_id: credentials.appId,
    redirect_uri: env.THREADS_REDIRECT_URI,
    // Profile, publishing, analytics and replies (Community lists, answers and hides them).
    // Deleting remote posts is not part of this consent/review flow.
    scope: ['threads_basic', 'threads_content_publish', 'threads_manage_insights', 'threads_read_replies', 'threads_manage_replies'].join(','),
    response_type: 'code',
    ...(state ? { state } : {}),
  });

  return `https://threads.net/oauth/authorize?${params.toString()}`;
};

export const handleThreadsOAuthCallback = async (code: string, userId: string) => {
  const credentials = await getThreadsCredentials(userId);
  const redirectUri = env.THREADS_REDIRECT_URI;

  const shortToken = await threadsApiRequest('/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.appId,
      client_secret: credentials.appSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });

  let accessToken = shortToken.access_token as string;
  let expiresIn: number | undefined;

  try {
    const longToken = await threadsApiRequest(`/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(credentials.appSecret)}&access_token=${encodeURIComponent(accessToken)}`);
    accessToken = longToken.access_token || accessToken;
    expiresIn = Number(longToken.expires_in) || undefined;
  } catch {
    // A short-lived token is still useful for development/test apps.
  }

  const profile = await threadsApiRequest(`/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(accessToken)}`);
  const encryptedToken = encrypt(accessToken);
  const tokenExpiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;

  const existingAccount = await prisma.threadsAccount.findUnique({
    where: { threadsUserId: profile.id },
    select: { userId: true },
  });
  if (existingAccount && existingAccount.userId !== userId) {
    throw new Error('Esta conta do Threads já está conectada a outro usuário.');
  }

  return prisma.threadsAccount.upsert({
    where: { threadsUserId: profile.id },
    update: {
      username: profile.username,
      name: profile.name,
      profilePicUrl: profile.threads_profile_picture_url,
      accessToken: encryptedToken,
      tokenExpiresAt,
      isActive: true,
      lastSyncAt: new Date(),
      userId,
    },
    create: {
      userId,
      threadsUserId: profile.id,
      username: profile.username,
      name: profile.name,
      profilePicUrl: profile.threads_profile_picture_url,
      accessToken: encryptedToken,
      tokenExpiresAt,
      isActive: true,
      lastSyncAt: new Date(),
    },
  });
};

export const getConnectedThreadsAccounts = async (userId: string) => {
  return prisma.threadsAccount.findMany({
    where: { userId, isActive: true },
    select: {
      id: true,
      threadsUserId: true,
      username: true,
      name: true,
      profilePicUrl: true,
      isActive: true,
      connectedAt: true,
      lastSyncAt: true,
      workspaceAccountId: true,
    },
  });
};

export const getDecryptedThreadsToken = async (accountId: string) => {
  const account = await prisma.threadsAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new Error('Conta do Threads não encontrada');
  return decrypt(account.accessToken);
};

export const disconnectThreadsAccount = async (accountId: string, userId: string) => {
  return prisma.threadsAccount.updateMany({
    where: { id: accountId, userId },
    data: { isActive: false },
  });
};
