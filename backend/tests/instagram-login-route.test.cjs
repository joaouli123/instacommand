const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

// Redirect outcomes of the Facebook and Instagram Login callbacks, with the services mocked.
const JWT_SECRET = 'isolated-route-test-secret-not-a-real-key-32';
const mock = (name, exports) => { require.cache[require.resolve(name)] = { exports }; };
let server, base, activeRows, facebookAccounts, facebookSkipped, userUpdates, instagramResult, instagramError, synced;
before(async () => {
  mock('../dist/config/env', { env: { JWT_SECRET, FRONTEND_URL: 'https://app.example.test', NODE_ENV: 'test' } });
  mock('../dist/lib/prisma', { getPrisma: () => ({
    user: { findUnique: async ({ where }) => ({ id: where.id, email: 'user@example.test' }), update: async (args) => { userUpdates.push(args); return {}; } },
    instagramAccount: { findMany: async ({ where }) => activeRows.filter((row) => row.userId === where.userId && row.isActive && (!where.authProvider || row.authProvider === where.authProvider)) },
  }) });
  mock('../dist/utils/oauth-nonce', { consumeOAuthNonce: async () => true });
  mock('../dist/middleware/auth', {
    authenticate: (req, _res, next) => { req.user = { id: 'current' }; next(); },
    verifyAuthToken: () => null,
    getBearerOrCookieToken: () => 'session-token',
  });
  mock('../dist/services/instagram/auth.service', {
    handleOAuthCallback: async () => ({ accounts: facebookAccounts, skippedPages: facebookSkipped, ownershipConflicts: 0 }),
    handleInstagramLoginCallback: async () => { if (instagramError) throw instagramError; return instagramResult; },
    getInstagramLoginOAuthUrl: async () => {
      if (!process.env.INSTAGRAM_APP_ID) { const error = new Error('INSTAGRAM_OAUTH_NOT_CONFIGURED'); error.statusCode = 503; throw error; }
      return 'https://www.instagram.com/oauth/authorize?client_id=x';
    },
  });
  mock('../dist/services/account-sync.service', { syncAccountsInBackground: (ids) => synced.push(...ids) });
  mock('../dist/services/x.service', {});
  const app = express();
  app.use('/auth', require('../dist/routes/auth.routes').default);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/auth`;
});
after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); delete process.env.INSTAGRAM_APP_ID; });
beforeEach(() => { activeRows = []; facebookAccounts = []; facebookSkipped = []; userUpdates = []; instagramResult = null; instagramError = null; synced = []; });

const state = (purpose) => jwt.sign({ sub: 'current', purpose, nonce: randomUUID(), binding: 'a'.repeat(64) }, JWT_SECRET, { expiresIn: '10m' });
const callback = async (path, purpose) => {
  const res = await fetch(`${base}${path}?code=abc&state=${encodeURIComponent(state(purpose))}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location'));
};

test('Facebook callback returning only already-connected profiles is a renewal with reason no_new_instagram', async () => {
  activeRows = [{ userId: 'current', igUserId: 'ig1', isActive: true, authProvider: 'facebook' }];
  facebookAccounts = [{ id: 'row-ig1', igUserId: 'ig1', isActive: true, selectionPending: false }];
  const location = await callback('/facebook/callback', 'meta');
  // Tokens and permissions were renewed: not a failure, open tabs must refresh.
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), 'no_new_instagram');
  assert.ok(location.searchParams.get('oauth_session'));
});

test('Facebook callback with a new profile still reports success', async () => {
  activeRows = [{ userId: 'current', igUserId: 'ig1', isActive: true, authProvider: 'facebook' }];
  facebookAccounts = [
    { id: 'row-ig1', igUserId: 'ig1', isActive: true, selectionPending: false },
    { id: 'row-ig2', igUserId: 'ig2', isActive: true, selectionPending: false },
  ];
  const location = await callback('/facebook/callback', 'meta');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), null);
});

test('Facebook callback keeps the existing pending and empty outcomes', async () => {
  facebookAccounts = [{ id: 'row-ig1', igUserId: 'ig1', isActive: false, selectionPending: true }];
  assert.equal((await callback('/facebook/callback', 'meta')).searchParams.get('connected'), 'pending');
  facebookAccounts = [];
  assert.equal((await callback('/facebook/callback', 'meta')).searchParams.get('reason'), 'no_professional_instagram');
});

test('Instagram Login callback reports a new account and starts the sync', async () => {
  instagramResult = { account: { id: 'row-1', isActive: true }, created: true, keptFacebookConnection: false };
  const location = await callback('/instagram/callback', 'instagram');
  assert.equal(location.pathname, '/accounts');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('provider'), 'instagram');
  assert.deepEqual(synced, ['row-1']);
});

test('Instagram Login callback for an account already active via Facebook reports no_new_instagram', async () => {
  instagramResult = { account: { id: 'row-1', isActive: true }, created: false, keptFacebookConnection: true };
  const location = await callback('/instagram/callback', 'instagram');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), 'no_new_instagram');
});

test('Instagram Login conflicts and state reuse across purposes are rejected', async () => {
  instagramError = new Error('META_ACCOUNT_WORKSPACE_CONFLICT');
  const location = await callback('/instagram/callback', 'instagram');
  assert.equal(location.searchParams.get('reason'), 'account_workspace_conflict');
  const wrongPurpose = await callback('/instagram/callback', 'meta');
  assert.equal(wrongPurpose.pathname, '/login');
});

test('the authorize URL route returns 503 with a clear message when not configured', async () => {
  delete process.env.INSTAGRAM_APP_ID;
  const missing = await fetch(`${base}/instagram/url`);
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).error, 'Login pelo Instagram ainda não configurado.');
  process.env.INSTAGRAM_APP_ID = 'set';
  const ok = await fetch(`${base}/instagram/url`);
  assert.equal(ok.status, 200);
  assert.ok((await ok.json()).url.startsWith('https://www.instagram.com/oauth/authorize'));
});

test('Facebook callback with only Pages that could not be added reports pages_not_added and a count, never names', async () => {
  facebookSkipped = [
    { id: 'p2', name: 'LigueMe', reason: 'no_page_token' },
    { id: 'p3', name: 'Other Page', reason: 'no_page_token' },
  ];
  const location = await callback('/facebook/callback', 'meta');
  assert.equal(location.searchParams.get('connected'), '0');
  assert.equal(location.searchParams.get('reason'), 'pages_not_added');
  assert.equal(location.searchParams.get('skipped_pages'), '2');
  assert.ok(!location.href.includes('LigueMe'));
  // Names are stored server-side for the authenticated accounts page.
  assert.equal(userUpdates.length, 1);
  assert.equal(userUpdates[0].where.id, 'current');
  assert.deepEqual(userUpdates[0].data.lastMetaSkippedPages.map((page) => page.name), ['LigueMe', 'Other Page']);
  assert.ok(userUpdates[0].data.lastMetaSkippedPagesAt instanceof Date);
});

test('Facebook callback with a new profile and skipped Pages keeps success and adds the count', async () => {
  facebookAccounts = [{ id: 'row-ig1', igUserId: 'ig1', isActive: true, selectionPending: false }];
  facebookSkipped = [{ id: 'p2', name: 'LigueMe', reason: 'no_page_token' }];
  const location = await callback('/facebook/callback', 'meta');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), null);
  assert.equal(location.searchParams.get('skipped_pages'), '1');
});

test('Instagram Login callback adds the public username to the redirect', async () => {
  instagramResult = { account: { id: 'row-1', isActive: true, igUsername: 'ligueme.ia' }, created: true, keptFacebookConnection: false };
  const location = await callback('/instagram/callback', 'instagram');
  assert.equal(location.searchParams.get('username'), 'ligueme.ia');
  assert.equal(location.searchParams.get('reason'), null);
});

test('Instagram Login re-authorizing the same active account reports instagram_same_account', async () => {
  instagramResult = { account: { id: 'row-1', isActive: true, igUsername: 'uxcode' }, created: false, keptFacebookConnection: false };
  const location = await callback('/instagram/callback', 'instagram');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), 'instagram_same_account');
  assert.equal(location.searchParams.get('username'), 'uxcode');
});

test('a new Facebook-only Page (no Instagram) counts as a new company', async () => {
  activeRows = [{ userId: 'current', igUserId: 'ig1', pageId: 'page1', isActive: true, authProvider: 'facebook' }];
  facebookAccounts = [
    { id: 'row-ig1', igUserId: 'ig1', pageId: 'page1', isActive: true, selectionPending: false },
    { id: 'row-fb2', igUserId: null, pageId: 'page2', isActive: true, selectionPending: false },
  ];
  const location = await callback('/facebook/callback', 'meta');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), null);
  assert.equal(location.searchParams.get('skipped_pages'), null);
});

test('renewing an existing Facebook-only Page is reported as nothing new', async () => {
  activeRows = [{ userId: 'current', igUserId: null, pageId: 'page2', isActive: true, authProvider: 'facebook' }];
  facebookAccounts = [{ id: 'row-fb2', igUserId: null, pageId: 'page2', isActive: true, selectionPending: false }];
  const location = await callback('/facebook/callback', 'meta');
  assert.equal(location.searchParams.get('connected'), '1');
  assert.equal(location.searchParams.get('reason'), 'no_new_instagram');
});
