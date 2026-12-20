import { accountKind } from './account-kind';
import { getPrisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { graphGet, graphGetAll } from '../../utils/instagram-api';
import { markInstagramLoginToken } from '../../utils/instagram-login-token';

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

// no_page_token: a Page without an Instagram whose own Page access token Meta
// did not return, so it cannot be saved as a Facebook-only company.
// no_instagram is kept for stored lists from before Facebook-only companies.
export type MetaSkippedPageReason = 'no_instagram' | 'no_page_token' | 'instagram_unreadable' | 'graph_error';
export type MetaSkippedPage = { id: string; name: string; reason: MetaSkippedPageReason };
export type MetaOAuthCallbackResult = {
  accounts: any[];
  // Pages (or portfolio assets) the authorization returned that did not
  // produce an Instagram account, so the UI can say why instead of silently
  // dropping them.
  skippedPages: MetaSkippedPage[];
  ownershipConflicts: number;
};

export const handleOAuthCallback = async (code: string, userId: string): Promise<MetaOAuthCallbackResult> => {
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
  const pages = await graphGetAll<{ id: string; name: string; access_token?: string; business?: { id?: string } }>(
    '/me/accounts',
    userToken,
    { fields: 'id,name,access_token,business', limit: 100 },
    20,
  ).catch(error => { pageFailure = error; return []; });

  const connectedAccounts: any[] = [];
  const pagesWithoutInstagram: Array<{ page: { id: string; name?: string; access_token?: string }; token: string; businessId: string }> = [];
  const skippedPages: MetaSkippedPage[] = [];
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
  // Instagram id -> the Business Portfolio it was discovered in.
  const instagramBusinessById = new Map<string, string>();

  try {
    const businesses = await graphGetAll<{ id: string; name?: string }>(
      '/me/businesses',
      userToken,
      { fields: 'id,name', limit: 100 },
      20,
    ).catch((error) => {
      console.warn('Meta /me/businesses skipped:', error instanceof Error ? error.message : 'unknown error');
      return [];
    }); // Granular grants can still identify the selected assets.

    const businessIds = new Set(businesses.map((business) => business.id));
    // A Page owned by a Business Portfolio names it even when /me/businesses
    // returns nothing. Its portfolio Instagram accounts are then discoverable.
    for (const page of pages) {
      if (page.business?.id) businessIds.add(String(page.business.id));
    }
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
          for (const account of accessibleInstagramAccounts) {
            if (!instagramBusinessById.has(account.id)) instagramBusinessById.set(account.id, businessId);
          }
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

    // The Page was saved earlier as a Facebook-only company and now has an
    // Instagram: upgrade that same row (keeping its posts and links) instead
    // of creating a second company for the same Page.
    const facebookOnly = page?.id
      ? await prisma.instagramAccount.findFirst({
          where: { userId, pageId: page.id, igUserId: null },
          select: { id: true, isActive: true },
        })
      : null;
    if (facebookOnly && page) {
      if (!existingAccount) {
        const needsSelection = facebookOnly.isActive === false;
        let upgraded;
        try {
          upgraded = await prisma.instagramAccount.update({
            where: { id: facebookOnly.id, userId },
            data: {
              igUserId: igId,
              igUsername: profileData.username,
              igName: profileData.name,
              igProfilePicUrl: profileData.profile_picture_url,
              igBio: profileData.biography,
              igFollowersCount: profileData.followers_count,
              igFollowsCount: profileData.follows_count,
              igMediaCount: profileData.media_count,
              pageId: page.id,
              pageName: page.name || null,
              pageAccessToken: encryptedToken,
              authProvider: 'facebook',
              grantedScopes: null,
              tokenExpiresAt: null,
              isActive: !needsSelection,
              selectionPending: needsSelection,
            },
          });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          ownershipConflicts += 1;
          return;
        }
        connectedAccounts.push(upgraded);
        return;
      }
      // This user already has the Instagram as its own company (for example
      // through Instagram Login): that row receives the Page below, and the
      // Facebook-only duplicate of the same Page is retired.
      await prisma.instagramAccount.update({
        where: { id: facebookOnly.id, userId },
        data: { isActive: false, selectionPending: false },
      });
    }

    // Meta can return previously shared assets as well as the current selection.
    // Refreshing one profile must not reactivate another profile that the owner
    // disconnected or left pending. Require an explicit in-app choice for those
    // existing inactive rows; new profiles and active connections stay seamless.
    const needsSelection = existingAccount?.isActive === false;
    // A partial portfolio response must not erase an existing Page or its token.
    const preservePage = !page && Boolean(existingAccount?.pageId);
    // The owner is part of the write so a concurrent claim by another
    // workspace cannot move this row; the insert then hits the unique igUserId.
    let account;
    try {
      account = await prisma.instagramAccount.upsert({
        where: { igUserId: igId, userId },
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
          // A Facebook token replaces an Instagram Login token on this row.
          ...(preservePage ? {} : { authProvider: 'facebook', grantedScopes: null, tokenExpiresAt: null }),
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
          authProvider: 'facebook',
          userId,
          isActive: true,
          selectionPending: false,
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      ownershipConflicts += 1;
      return;
    }
    connectedAccounts.push(account);
  };

  // A Facebook Page without a linked Instagram becomes a Facebook-only company
  // (igUserId null). Only the Page's own access token is stored: a user token
  // would let the row act beyond this Page.
  const saveFacebookOnlyPage = async (page: { id: string; name?: string }, pageAccessToken: string) => {
    const conflicting = await prisma.instagramAccount.findFirst({
      where: { pageId: page.id, igUserId: null, userId: { not: userId } },
      select: { id: true },
    });
    if (conflicting) {
      // Never move another customer's Facebook-only company implicitly.
      ownershipConflicts += 1;
      return;
    }
    // The Page already belongs to one of this user's Instagram companies (the
    // Instagram was unlinked in Meta since): do not create a duplicate company.
    const instagramCompany = await prisma.instagramAccount.findFirst({
      where: { userId, pageId: page.id, igUserId: { not: null } },
      select: { id: true },
    });
    if (instagramCompany) return;

    const pageName = page.name || page.id;
    const encryptedToken = encrypt(pageAccessToken);
    const existing = await prisma.instagramAccount.findFirst({
      where: { userId, pageId: page.id, igUserId: null },
      select: { id: true, isActive: true },
    });
    // Same rule as Instagram rows: a company the owner disconnected needs an
    // explicit in-app choice before it becomes active again.
    const needsSelection = existing?.isActive === false;
    const data = {
      igUsername: pageName,
      pageId: page.id,
      pageName,
      pageAccessToken: encryptedToken,
      authProvider: 'facebook',
      grantedScopes: null,
      tokenExpiresAt: null,
    };
    const account = existing
      ? await prisma.instagramAccount.update({
          where: { id: existing.id, userId },
          data: { ...data, isActive: !needsSelection, selectionPending: needsSelection },
        })
      : await prisma.instagramAccount.create({
          data: { ...data, igUserId: null, userId, isActive: true, selectionPending: false },
        });
    connectedAccounts.push(account);
  };

  const pagesById = new Map<string, { id: string; name?: string; access_token?: string }>();
  for (const page of [...pages, ...businessPages]) {
    const previous = pagesById.get(page.id);
    if (!previous || (!previous.access_token && page.access_token)) pagesById.set(page.id, page);
  }

  console.info('Meta OAuth assets discovered:', {
    pages: pagesById.size,
    portfolioInstagramAccounts: businessInstagramAccounts.length,
  });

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
    const pageName = page.name || page.id;
    let igData: any;
    try {
      igData = await graphGet(`/${page.id}`, pageToken, { fields: 'instagram_business_account,business' });
    } catch (error) {
      pageFailure = error;
      skippedPages.push({ id: page.id, name: pageName, reason: 'graph_error' });
      continue;
    }

    if (igData?.instagram_business_account) {
      const igId = igData.instagram_business_account.id;

      // Get IG account details
      const profileFields = 'username,name,profile_picture_url,biography,followers_count,follows_count,media_count';
      let profileData: any;
      try {
        profileData = await graphGet(`/${igId}`, pageToken, { fields: profileFields });
      } catch (error) {
        // Business Login can link the Page while granting the Instagram asset
        // only to the user token; retry with it before skipping the Page.
        profileData = pageToken !== userToken
          ? await graphGet(`/${igId}`, userToken, { fields: profileFields }).catch(() => null)
          : null;
        if (!profileData) {
          console.warn('Meta linked Instagram unreadable:', {
            page: pageName,
            message: error instanceof Error ? error.message : 'unknown error',
          });
          pageFailure = error;
          skippedPages.push({ id: page.id, name: pageName, reason: 'graph_error' });
          continue;
        }
      }
      if (!profileData?.username) {
        skippedPages.push({ id: page.id, name: pageName, reason: 'instagram_unreadable' });
        continue;
      }

      await saveInstagramAccount(igId, profileData, page, pageToken);
    } else if (page.access_token) {
      // Decided after the loop: it may pair with its portfolio's Instagram,
      // otherwise it becomes a Facebook-only company.
      const businessId = String(igData?.business?.id || (discoveredPage as any).business?.id || '');
      pagesWithoutInstagram.push({ page, token: page.access_token, businessId });
    } else {
      // Without its own Page token the Page cannot be managed safely.
      skippedPages.push({ id: page.id, name: pageName, reason: 'no_page_token' });
    }
  }

  // Meta can leave the Page -> Instagram field empty while the Page and the
  // Instagram live in the same Business Portfolio and were both selected in
  // this authorization (Accounts Center links). Pair them only when the
  // match is unambiguous: one Page without Instagram and one unpaired
  // Instagram in that portfolio, and the Page token can read that Instagram.
  const pairedInstagramIds = new Set(connectedAccounts.map((account: any) => account.igUserId));
  const profileFieldList = 'username,name,profile_picture_url,biography,followers_count,follows_count,media_count';
  for (const candidate of pagesWithoutInstagram) {
    const samePortfolioPages = pagesWithoutInstagram.filter((other) => candidate.businessId && other.businessId === candidate.businessId);
    const portfolioInstagram = candidate.businessId
      ? [...new Set(businessInstagramAccounts
        .filter((account) => instagramBusinessById.get(account.id) === candidate.businessId && !pairedInstagramIds.has(account.id))
        .map((account) => account.id))]
      : [];
    let paired = false;
    if (samePortfolioPages.length === 1 && portfolioInstagram.length === 1) {
      const igId = portfolioInstagram[0];
      const linkedElsewhere = await prisma.instagramAccount.findFirst({
        where: { igUserId: igId, userId, pageId: { notIn: ['', candidate.page.id] } },
        select: { id: true },
      });
      const profile = linkedElsewhere
        ? null
        : await graphGet(`/${igId}`, candidate.token, { fields: profileFieldList }).catch(() => null);
      if (profile?.username) {
        console.info('Meta paired Page with portfolio Instagram:', { page: candidate.page.name || candidate.page.id, instagram: profile.username });
        await saveInstagramAccount(igId, profile, candidate.page, candidate.token);
        pairedInstagramIds.add(igId);
        paired = true;
      }
    }
    if (!paired) await saveFacebookOnlyPage(candidate.page, candidate.token);
  }

  const connectedInstagramIds = new Set(connectedAccounts.map((account: any) => account.igUserId));
  for (const portfolioAccount of businessInstagramAccounts) {
    if (connectedInstagramIds.has(portfolioAccount.id)) continue;

    // One unreadable portfolio asset must not abort the whole callback.
    const profileData = portfolioAccount.username
      ? portfolioAccount
      : await graphGet(`/${portfolioAccount.id}`, userToken, {
          fields: 'username,name,profile_picture_url,biography,followers_count,follows_count,media_count',
        }).catch(() => null);
    if (!profileData?.username) {
      skippedPages.push({
        id: portfolioAccount.id,
        name: portfolioAccount.name || portfolioAccount.id,
        reason: profileData ? 'instagram_unreadable' : 'graph_error',
      });
      continue;
    }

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
  console.info('Meta OAuth result:', {
    connected: connectedAccounts.length,
    skipped: skippedPages.length,
    ownershipConflicts,
    skippedPages: skippedPages.map((skipped) => `${skipped.name} (${skipped.reason})`),
  });

  // Only a Graph failure with nothing else to report is an error; Pages that
  // simply have no Instagram are a valid (reportable) result.
  if (!connectedAccounts.length && pageFailure && !skippedPages.some((skipped) => skipped.reason !== 'graph_error')) throw pageFailure;
  return { accounts: connectedAccounts, skippedPages, ownershipConflicts };
};

// kind tells Instagram companies from Facebook-only companies (a Page
// without a linked Instagram, igUserId null).
const withKind = <T extends { igUserId: string | null }>(accounts: T[]) =>
  accounts.map((account) => ({ ...account, kind: accountKind(account) }));

export const getConnectedAccounts = async (userId: string) => {
  return withKind(await prisma.instagramAccount.findMany({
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
  }));
};

export const getPendingConnectedAccounts = async (userId: string) => {
  return withKind(await prisma.instagramAccount.findMany({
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
  }));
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
  const token = decrypt(account.pageAccessToken);
  // The stored provider, not the token text, decides the Graph host.
  if (account.authProvider === 'instagram') markInstagramLoginToken(token);
  return token;
};

// Business Login for Instagram grants instagram_business_* permissions. The
// rest of the app checks the Facebook Login names, so expose both.
const INSTAGRAM_LOGIN_SCOPE_ALIASES: Record<string, string[]> = {
  instagram_business_basic: ['instagram_basic'],
  instagram_business_content_publish: ['instagram_content_publish'],
  instagram_business_manage_comments: ['instagram_manage_comments'],
  instagram_business_manage_messages: ['instagram_manage_messages'],
  instagram_business_manage_insights: ['instagram_manage_insights'],
};

export const expandInstagramLoginScopes = (granted: string[]) => {
  const scopes = new Set<string>();
  for (const scope of granted.map((value) => value.trim()).filter(Boolean)) {
    scopes.add(scope);
    for (const alias of INSTAGRAM_LOGIN_SCOPE_ALIASES[scope] || []) scopes.add(alias);
  }
  return [...scopes];
};

export const getInstagramGrantedPermissions = async (accountId: string): Promise<string[]> => {
  const account = await prisma.instagramAccount.findUnique({
    where: { id: accountId },
    select: { userId: true, pageAccessToken: true, authProvider: true, grantedScopes: true, tokenExpiresAt: true },
  });
  if (!account) throw new Error('Account not found');
  if (account.authProvider === 'instagram') {
    // Instagram Login tokens cannot be inspected with the Facebook app's
    // debug_token. Meta returns the granted permissions with the token.
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
      throw new Error('A autorização da conta não é mais válida. Reconecte a conta para continuar.');
    }
    // Rows saved without Meta's "permissions" field hold the requested scopes;
    // an empty value falls back to them (Instagram Login is all-or-nothing).
    const granted = (account.grantedScopes || '').split(',').map((scope) => scope.trim()).filter(Boolean);
    return expandInstagramLoginScopes(granted.length ? granted : instagramScopes());
  }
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

// ---------------------------------------------------------------------------
// Business Login for Instagram (Instagram API with Instagram Login).
// Connects an Instagram professional account directly, without a Facebook Page.
// ---------------------------------------------------------------------------

export const getInstagramLoginCredentials = async (_userId?: string): Promise<MetaCredentials> => {
  // Only the platform app is supported: there are no workspace-owned
  // Instagram app fields, and the Facebook app's ID/secret are a different pair.
  const appId = process.env.INSTAGRAM_APP_ID || env.INSTAGRAM_APP_ID || '';
  const appSecret = process.env.INSTAGRAM_APP_SECRET || env.INSTAGRAM_APP_SECRET || '';
  return appId && appSecret ? { appId, appSecret, clientToken: '' } : { appId: '', appSecret: '', clientToken: '' };
};

const instagramScopes = () => (env.INSTAGRAM_OAUTH_SCOPES || '')
  .split(/[\s,]+/)
  .map((scope) => scope.trim())
  .filter(Boolean);

export const getInstagramLoginOAuthUrl = async (userId: string, state?: string, options: { forceReauth?: boolean } = {}) => {
  const credentials = await getInstagramLoginCredentials(userId);
  if (!credentials.appId || !credentials.appSecret) {
    throw new AppError('INSTAGRAM_OAUTH_NOT_CONFIGURED', 503);
  }
  const params = new URLSearchParams({
    client_id: credentials.appId,
    redirect_uri: env.INSTAGRAM_REDIRECT_URI,
    response_type: 'code',
    scope: instagramScopes().join(','),
    // instagram.com otherwise silently reuses the logged-in account, so a
    // second "Entrar com Instagram" could never add a different profile.
    ...(options.forceReauth === false ? {} : { force_reauth: 'true' }),
    ...(state ? { state } : {}),
  });
  return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
};

const instagramLoginRequest = async (url: string, options: RequestInit = {}) => {
  const response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(30_000) });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || data?.error || data?.error_type) {
    // Never include the provider payload: it can echo codes or tokens.
    const code = data?.error?.code ?? data?.code;
    throw new Error(`INSTAGRAM_LOGIN_REQUEST_FAILED${code ? `:${code}` : ''}:${response.status}`);
  }
  return data;
};

const INSTAGRAM_PROFILE_FIELDS = 'user_id,username,name,profile_picture_url,biography,followers_count,follows_count,media_count,account_type';
// Meta's /me field table for Instagram Login does not list biography, so the
// retry only drops it and keeps the counts.
const INSTAGRAM_PROFILE_FALLBACK_FIELDS = 'user_id,username,name,profile_picture_url,followers_count,follows_count,media_count,account_type';

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === 'P2002';

const parseGrantedScopes = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') return value.split(',');
  return [];
};

export const handleInstagramLoginCallback = async (rawCode: string, userId: string) => {
  const credentials = await getInstagramLoginCredentials(userId);
  if (!credentials.appId || !credentials.appSecret) throw new AppError('INSTAGRAM_OAUTH_NOT_CONFIGURED', 503);
  // Instagram appends "#_" to the redirect; it is not part of the code.
  const code = rawCode.replace(/#_$/, '');

  const shortResponse = await instagramLoginRequest('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.appId,
      client_secret: credentials.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: env.INSTAGRAM_REDIRECT_URI,
      code,
    }),
  });
  // Meta documents the response wrapped in data[]; older apps get it flat.
  const shortToken = Array.isArray(shortResponse?.data) ? shortResponse.data[0] || {} : shortResponse;
  if (typeof shortToken.access_token !== 'string' || !shortToken.access_token) throw new Error('INSTAGRAM_LOGIN_NO_TOKEN');
  const returnedScopes = parseGrantedScopes(shortToken.permissions).map((scope) => scope.trim()).filter(Boolean);
  // Instagram Login grants the requested scopes all-or-nothing; when Meta omits
  // "permissions" store the requested set instead of an empty grant.
  const grantedScopes = returnedScopes.length ? returnedScopes : instagramScopes();

  const longParams = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: credentials.appSecret,
    access_token: shortToken.access_token,
  });
  const longToken = await instagramLoginRequest(`https://graph.instagram.com/access_token?${longParams.toString()}`);
  if (typeof longToken.access_token !== 'string' || !longToken.access_token) throw new Error('INSTAGRAM_LOGIN_NO_TOKEN');
  const accessToken: string = longToken.access_token;
  markInstagramLoginToken(accessToken);
  const expiresIn = Number(longToken.expires_in) || 60 * 24 * 60 * 60;
  const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

  let profile: any;
  try {
    profile = await graphGet('/me', accessToken, { fields: INSTAGRAM_PROFILE_FIELDS });
  } catch {
    // Some fields can be unavailable for an account; keep everything else.
    profile = await graphGet('/me', accessToken, { fields: INSTAGRAM_PROFILE_FALLBACK_FIELDS });
  }
  // user_id is the professional account ID, the same ID Facebook Login stores.
  // Never fall back to "id" or the token response's user_id: both are
  // Instagram-scoped IDs and would duplicate the account under another key.
  const igUserId = profile?.user_id ? String(profile.user_id) : '';
  if (!igUserId || !profile?.username) throw new Error('INSTAGRAM_LOGIN_NO_PROFILE');

  const profileFields = {
    igUsername: profile.username,
    // Only overwrite fields Meta actually returned.
    ...(typeof profile.name === 'string' ? { igName: profile.name } : {}),
    ...(typeof profile.profile_picture_url === 'string' ? { igProfilePicUrl: profile.profile_picture_url } : {}),
    ...(typeof profile.biography === 'string' ? { igBio: profile.biography } : {}),
    ...(typeof profile.followers_count === 'number' ? { igFollowersCount: profile.followers_count } : {}),
    ...(typeof profile.follows_count === 'number' ? { igFollowsCount: profile.follows_count } : {}),
    ...(typeof profile.media_count === 'number' ? { igMediaCount: profile.media_count } : {}),
  };

  const existing = await prisma.instagramAccount.findUnique({
    where: { igUserId },
    select: { id: true, userId: true, isActive: true, authProvider: true },
  });
  if (existing && existing.userId !== userId) {
    // Never transfer another workspace's account implicitly during OAuth.
    throw new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
  }

  if (existing && existing.isActive && existing.authProvider !== 'instagram') {
    // An active Facebook Login connection keeps its Page token and features;
    // only the public profile is refreshed.
    const updated = await prisma.instagramAccount.updateMany({ where: { igUserId, userId }, data: profileFields });
    if (updated.count === 0) throw new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
    const account = await prisma.instagramAccount.findUnique({ where: { igUserId } });
    if (!account || account.userId !== userId) throw new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
    return { account, created: false, keptFacebookConnection: true };
  }

  const encryptedToken = encrypt(accessToken);
  const connection = {
    authProvider: 'instagram',
    grantedScopes: grantedScopes.join(','),
    pageId: '',
    pageName: null,
    pageAccessToken: encryptedToken,
    tokenExpiresAt,
    isActive: true,
    selectionPending: false,
  };
  // The owner is part of the write: if another workspace claimed the row since
  // the check above, the update matches nothing and the insert hits the unique
  // igUserId, which is reported as the same ownership conflict.
  let account;
  try {
    account = await prisma.instagramAccount.upsert({
      where: { igUserId, userId },
      update: { ...profileFields, ...connection },
      create: { igUserId, userId, ...profileFields, ...connection },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
    throw error;
  }
  return { account, created: !existing || !existing.isActive, keptFacebookConnection: false };
};

const REFRESH_WINDOW_MS = 15 * 24 * 60 * 60 * 1000;
// Meta only refreshes tokens at least 24h old; a fresh token expires in ~60 days.
const MIN_TOKEN_AGE_MS = 24 * 60 * 60 * 1000;
const LONG_LIVED_TOKEN_MS = 60 * 24 * 60 * 60 * 1000;

/**
 * Refreshes long-lived Instagram Login tokens that expire within 15 days.
 * Accounts are kept when a refresh fails; only a sanitized reason is logged.
 */
export const refreshExpiringInstagramLoginTokens = async (now = new Date()) => {
  const accounts = await prisma.instagramAccount.findMany({
    where: {
      authProvider: 'instagram',
      isActive: true,
      tokenExpiresAt: { gt: now, lte: new Date(now.getTime() + REFRESH_WINDOW_MS) },
    },
    select: { id: true, pageAccessToken: true, tokenExpiresAt: true },
    take: 500,
  });
  let refreshed = 0;
  let failed = 0;
  for (const account of accounts) {
    // tokenExpiresAt - 60 days approximates when the token was issued.
    const issuedAt = account.tokenExpiresAt!.getTime() - LONG_LIVED_TOKEN_MS;
    if (now.getTime() - issuedAt < MIN_TOKEN_AGE_MS) continue;
    try {
      const params = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: decrypt(account.pageAccessToken) });
      const data = await instagramLoginRequest(`https://graph.instagram.com/refresh_access_token?${params.toString()}`);
      if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('INSTAGRAM_LOGIN_NO_TOKEN');
      markInstagramLoginToken(data.access_token);
      const expiresIn = Number(data.expires_in) || LONG_LIVED_TOKEN_MS / 1000;
      await prisma.instagramAccount.update({
        where: { id: account.id },
        data: { pageAccessToken: encrypt(data.access_token), tokenExpiresAt: new Date(now.getTime() + expiresIn * 1000) },
      });
      refreshed += 1;
    } catch (error) {
      failed += 1;
      const reason = error instanceof Error && error.message.startsWith('INSTAGRAM_LOGIN_') ? error.message : 'request_failed';
      console.warn('Instagram Login token refresh failed:', { accountId: account.id, reason });
    }
  }
  return { checked: accounts.length, refreshed, failed };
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
