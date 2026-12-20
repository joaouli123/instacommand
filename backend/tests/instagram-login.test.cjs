const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

// Business Login for Instagram, exercised without network, real credentials or database writes.
const originalFetch = global.fetch;
const originalWarn = console.warn;
const mock = (name, exports) => { require.cache[require.resolve(name)] = { exports }; };
mock('../dist/config/env', { env: {
  ENCRYPTION_KEY: 'test-only-encryption-key-32-characters',
  FB_APP_ID: 'facebook-app-id', FB_APP_SECRET: 'facebook-app-secret',
  META_GRAPH_API_VERSION: 'v25.0',
  INSTAGRAM_REDIRECT_URI: 'https://api.example.test/api/auth/instagram/callback',
  INSTAGRAM_OAUTH_SCOPES: 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_manage_insights',
} });
let rows, writes, calls, profile, profileFailsOnce, refreshResponse, tokenPermissions, upsertError;
mock('../dist/lib/prisma', { getPrisma: () => ({
  user: { findUnique: async () => null },
  instagramAccount: {
    findUnique: async ({ where }) => rows[where.igUserId || where.id] || null,
    findMany: async ({ where }) => Object.values(rows).filter((row) => row.authProvider === where.authProvider && row.isActive
      && row.tokenExpiresAt > where.tokenExpiresAt.gt && row.tokenExpiresAt <= where.tokenExpiresAt.lte),
    update: async (args) => { writes.push({ op: 'update', ...args }); const key = args.where.igUserId || args.where.id; return { ...rows[key], ...args.data }; },
    updateMany: async (args) => {
      const row = rows[args.where.igUserId];
      const matches = row && row.userId === args.where.userId;
      if (matches) writes.push({ op: 'updateMany', ...args });
      return { count: matches ? 1 : 0 };
    },
    upsert: async (args) => {
      if (upsertError) throw upsertError;
      writes.push({ op: 'upsert', ...args });
      const existing = rows[args.where.igUserId];
      return { id: `row-${args.where.igUserId}`, ...(existing ? { ...existing, ...args.update } : args.create) };
    },
  },
}) });

const auth = require('../dist/services/instagram/auth.service');
const { normalizeGraphPagePath, graphGet } = require('../dist/utils/instagram-api');

beforeEach(() => {
  process.env.INSTAGRAM_APP_ID = 'instagram-app-id';
  process.env.INSTAGRAM_APP_SECRET = 'instagram-app-secret';
  rows = {}; writes = []; calls = []; profileFailsOnce = false; upsertError = null;
  tokenPermissions = 'instagram_business_basic,instagram_business_manage_comments';
  profile = { user_id: '17841400000000001', id: 'app-scoped-id', username: 'solo_profile', name: 'Solo', followers_count: 10, follows_count: 2, media_count: 3 };
  refreshResponse = { access_token: 'IGAArefreshed-token', expires_in: 5184000 };
  global.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const json = (body, ok = true) => ({ ok, status: ok ? 200 : 400, headers: new Map(), json: async () => body });
    if (url.href === 'https://api.instagram.com/oauth/access_token') {
      return json({ data: [{ access_token: 'IGAAshort-token', user_id: 'instagram-scoped-id', ...(tokenPermissions === undefined ? {} : { permissions: tokenPermissions }) }] });
    }
    if (url.origin === 'https://graph.instagram.com' && url.pathname === '/access_token') return json({ access_token: 'IGAAlong-token', token_type: 'bearer', expires_in: 5183944 });
    if (url.origin === 'https://graph.instagram.com' && url.pathname === '/refresh_access_token') return json(refreshResponse, !refreshResponse.error);
    if (url.pathname === '/v25.0/me') {
      if (profileFailsOnce) { profileFailsOnce = false; return json({ error: { code: 100, message: 'Tried accessing nonexisting field' } }, false); }
      return json(profile);
    }
    return json({ data: [] });
  };
  console.warn = () => {};
});
after(() => {
  global.fetch = originalFetch; console.warn = originalWarn;
  delete process.env.INSTAGRAM_APP_ID; delete process.env.INSTAGRAM_APP_SECRET;
});

test('authorize URL uses the Instagram app, Instagram host and instagram_business scopes', async () => {
  const url = new URL(await auth.getInstagramLoginOAuthUrl('user', 'safe-state'));
  assert.equal(url.origin, 'https://www.instagram.com');
  assert.equal(url.pathname, '/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'instagram-app-id');
  assert.notEqual(url.searchParams.get('client_id'), 'facebook-app-id');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://api.example.test/api/auth/instagram/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), 'safe-state');
  assert.deepEqual(url.searchParams.get('scope').split(','), [
    'instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments',
    'instagram_business_manage_messages', 'instagram_business_manage_insights',
  ]);
});

test('authorize URL forces the Instagram login screen so another account can be added', async () => {
  const url = new URL(await auth.getInstagramLoginOAuthUrl('user', 'safe-state'));
  assert.equal(url.searchParams.get('force_reauth'), 'true');
  const opted = new URL(await auth.getInstagramLoginOAuthUrl('user', 'safe-state', { forceReauth: false }));
  assert.equal(opted.searchParams.get('force_reauth'), null);
});

test('missing Instagram app configuration is a 503, never the Facebook app', async () => {
  delete process.env.INSTAGRAM_APP_SECRET;
  await assert.rejects(auth.getInstagramLoginOAuthUrl('user'), (error) => error.statusCode === 503 && error.message === 'INSTAGRAM_OAUTH_NOT_CONFIGURED');
});

test('callback strips #_, exchanges for a long-lived token and creates a Page-less account', async () => {
  const result = await auth.handleInstagramLoginCallback('the-code#_', 'current');
  const exchange = calls.find((call) => call.url.href === 'https://api.instagram.com/oauth/access_token');
  assert.equal(exchange.init.method, 'POST');
  const form = new URLSearchParams(exchange.init.body);
  assert.equal(form.get('code'), 'the-code');
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('client_id'), 'instagram-app-id');
  const longLived = calls.find((call) => call.url.pathname === '/access_token');
  assert.equal(longLived.url.searchParams.get('grant_type'), 'ig_exchange_token');
  const me = calls.find((call) => call.url.pathname === '/v25.0/me');
  assert.equal(me.url.origin, 'https://graph.instagram.com');
  assert.ok(me.url.searchParams.get('fields').split(',').includes('user_id'));

  assert.equal(result.created, true);
  assert.equal(writes.length, 1);
  const { create } = writes[0];
  assert.equal(writes[0].where.igUserId, '17841400000000001');
  assert.equal(create.authProvider, 'instagram');
  assert.equal(create.pageId, '');
  assert.equal(create.pageName, null);
  assert.equal(create.isActive, true);
  assert.equal(create.selectionPending, false);
  assert.notEqual(create.pageAccessToken, 'IGAAlong-token');
  assert.equal(auth.decryptSecret(create.pageAccessToken), 'IGAAlong-token');
  assert.ok(create.tokenExpiresAt.getTime() > Date.now() + 59 * 24 * 3600 * 1000);
  assert.equal(create.grantedScopes, 'instagram_business_basic,instagram_business_manage_comments');
});

test('only /me user_id is used as the professional account id', async () => {
  await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(writes[0].where.igUserId, '17841400000000001');
  assert.equal(writes[0].where.userId, 'current');
});

test('without /me user_id nothing is saved: the app-scoped and token ids are never used', async () => {
  delete profile.user_id;
  await assert.rejects(auth.handleInstagramLoginCallback('code', 'current'), /INSTAGRAM_LOGIN_NO_PROFILE/);
  assert.equal(writes.length, 0);
});

test('a token response without permissions stores the requested scopes', async () => {
  tokenPermissions = undefined;
  await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(writes[0].create.grantedScopes.split(',').length, 5);
  assert.ok(writes[0].create.grantedScopes.includes('instagram_business_manage_messages'));
});

test('an empty stored grant falls back to the requested scopes', async () => {
  rows.acc = { userId: 'current', pageAccessToken: 'x', authProvider: 'instagram', grantedScopes: '', tokenExpiresAt: new Date(Date.now() + 86400000) };
  const scopes = await auth.getInstagramGrantedPermissions('acc');
  assert.ok(scopes.includes('instagram_manage_messages'));
  assert.ok(scopes.includes('instagram_manage_insights'));
});

test('profile fields unavailable for an account fall back without biography but keep the counts', async () => {
  profileFailsOnce = true;
  const result = await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(result.created, true);
  const meCalls = calls.filter((call) => call.url.pathname === '/v25.0/me');
  assert.equal(meCalls.length, 2);
  const retryFields = meCalls[1].url.searchParams.get('fields').split(',');
  assert.equal(retryFields.includes('biography'), false);
  for (const field of ['user_id', 'followers_count', 'follows_count', 'media_count']) assert.ok(retryFields.includes(field));
});

test('a concurrent claim by another workspace (unique violation) is a conflict', async () => {
  upsertError = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
  await assert.rejects(auth.handleInstagramLoginCallback('code', 'current'), /META_ACCOUNT_WORKSPACE_CONFLICT/);
});

test('an account owned by another workspace is a conflict and is not written', async () => {
  rows['17841400000000001'] = { id: 'row', userId: 'other', isActive: true, authProvider: 'facebook' };
  await assert.rejects(auth.handleInstagramLoginCallback('code', 'current'), /META_ACCOUNT_WORKSPACE_CONFLICT/);
  assert.equal(writes.length, 0);
});

test('an active Facebook Login connection keeps its token and provider; only the profile is refreshed', async () => {
  rows['17841400000000001'] = { id: 'row', userId: 'current', isActive: true, authProvider: 'facebook', pageId: 'page1' };
  const result = await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(result.created, false);
  assert.equal(result.keptFacebookConnection, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].op, 'updateMany');
  assert.deepEqual(writes[0].where, { igUserId: '17841400000000001', userId: 'current' });
  assert.equal(writes[0].data.igUsername, 'solo_profile');
  for (const key of ['pageAccessToken', 'authProvider', 'pageId', 'tokenExpiresAt', 'igBio']) assert.equal(key in writes[0].data, false);
});

test('a disconnected Facebook row is reactivated through Instagram Login', async () => {
  rows['17841400000000001'] = { id: 'row', userId: 'current', isActive: false, authProvider: 'facebook', pageId: 'page1' };
  const result = await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(result.created, true);
  assert.equal(writes[0].op, 'upsert');
  assert.equal(writes[0].update.authProvider, 'instagram');
  assert.equal(writes[0].update.isActive, true);
  assert.equal(writes[0].update.pageId, '');
});

test('reconnecting an active Instagram Login account renews the token without counting as new', async () => {
  rows['17841400000000001'] = { id: 'row', userId: 'current', isActive: true, authProvider: 'instagram', pageId: '' };
  const result = await auth.handleInstagramLoginCallback('code', 'current');
  assert.equal(result.created, false);
  assert.equal(result.keptFacebookConnection, false);
  assert.equal(auth.decryptSecret(writes[0].update.pageAccessToken), 'IGAAlong-token');
});

test('Instagram Login tokens are routed to graph.instagram.com; Facebook tokens keep graph.facebook.com', async () => {
  await graphGet('/17841400000000001/media', 'IGAAsome-token');
  await graphGet('/17841400000000001/media', 'EAAsome-token');
  const [ig, fb] = calls.slice(-2);
  assert.equal(ig.url.origin, 'https://graph.instagram.com');
  assert.equal(ig.url.pathname, '/v25.0/17841400000000001/media');
  assert.equal(fb.url.origin, 'https://graph.facebook.com');
});

test('the stored provider routes a token to graph.instagram.com even without the IG prefix', async () => {
  const { isInstagramLoginTokenValue } = require('../dist/services/instagram/instagram-login-capabilities');
  rows.ig = { id: 'ig', authProvider: 'instagram', pageAccessToken: auth.encryptSecret('EAAnew-format-instagram-token') };
  rows.fb = { id: 'fb', authProvider: 'facebook', pageAccessToken: auth.encryptSecret('EAApage-token') };
  const igToken = await auth.getDecryptedToken('ig');
  const fbToken = await auth.getDecryptedToken('fb');
  assert.equal(isInstagramLoginTokenValue(igToken), true);
  assert.equal(isInstagramLoginTokenValue(fbToken), false);
  await graphGet('/1784/media', igToken);
  await graphGet('/1784/media', fbToken);
  const [ig, fb] = calls.slice(-2);
  assert.equal(ig.url.origin, 'https://graph.instagram.com');
  assert.equal(fb.url.origin, 'https://graph.facebook.com');
});

test('pagination cursors from either host are normalized without the token', () => {
  for (const next of [
    'https://graph.instagram.com/v25.0/1784/media?after=abc&access_token=IGAAsecret',
    'https://graph.instagram.com/v22.0/1784/media?after=abc&access_token=IGAAsecret',
    'https://graph.facebook.com/v25.0/1784/media?after=abc&access_token=EAAsecret',
  ]) assert.equal(normalizeGraphPagePath(next), '/1784/media?after=abc');
});

test('granted Instagram Login permissions are exposed with their Facebook Login names', async () => {
  rows.acc = { userId: 'current', pageAccessToken: 'x', authProvider: 'instagram', grantedScopes: 'instagram_business_basic,instagram_business_manage_comments', tokenExpiresAt: new Date(Date.now() + 86400000) };
  const scopes = await auth.getInstagramGrantedPermissions('acc');
  assert.ok(scopes.includes('instagram_manage_comments'));
  assert.ok(scopes.includes('instagram_business_manage_comments'));
  assert.equal(scopes.includes('instagram_manage_insights'), false);
  assert.equal(calls.length, 0); // no debug_token against the Facebook app
});

test('expiring Instagram Login tokens are refreshed; failures keep the account', async () => {
  const now = new Date();
  const day = 86400000;
  rows.soon = { id: 'soon', authProvider: 'instagram', isActive: true, pageAccessToken: auth.encryptSecret('IGAAold-token'), tokenExpiresAt: new Date(now.getTime() + 5 * day) };
  rows.later = { id: 'later', authProvider: 'instagram', isActive: true, pageAccessToken: auth.encryptSecret('IGAAother'), tokenExpiresAt: new Date(now.getTime() + 40 * day) };
  rows.facebook = { id: 'facebook', authProvider: 'facebook', isActive: true, pageAccessToken: 'x', tokenExpiresAt: new Date(now.getTime() + 5 * day) };
  const result = await auth.refreshExpiringInstagramLoginTokens(now);
  assert.deepEqual(result, { checked: 1, refreshed: 1, failed: 0 });
  const refresh = calls.find((call) => call.url.pathname === '/refresh_access_token');
  assert.equal(refresh.url.searchParams.get('grant_type'), 'ig_refresh_token');
  assert.equal(refresh.url.searchParams.get('access_token'), 'IGAAold-token');
  assert.equal(writes[0].where.id, 'soon');
  assert.equal(auth.decryptSecret(writes[0].data.pageAccessToken), 'IGAArefreshed-token');

  writes = [];
  const logged = [];
  console.warn = (...args) => logged.push(JSON.stringify(args));
  refreshResponse = { error: { message: 'Invalid token IGAAold-token' } };
  const failed = await auth.refreshExpiringInstagramLoginTokens(now);
  assert.deepEqual(failed, { checked: 1, refreshed: 0, failed: 1 });
  assert.equal(writes.length, 0);
  assert.equal(logged.some((line) => line.includes('IGAAold-token')), false);
});
