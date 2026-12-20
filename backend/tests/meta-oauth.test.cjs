const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

// Exercise the compiled callback without network, real credentials or database writes.
const originalFetch = global.fetch;
const originalInfo = console.info;
let pages, owners, writes, graphError, portfolio, sharedPortfolio, businessPages, rows, rowWrites;
// Minimal where-matcher for the findFirst calls that handle Facebook-only rows.
const matchesWhere = (row, where) => Object.entries(where).every(([key, value]) =>
  value && typeof value === 'object' && 'not' in value ? row[key] !== value.not : row[key] === value);
const replaceModule = (name, exports) => {
  require.cache[require.resolve(name)] = { exports };
};
replaceModule('../dist/config/env', { env: {
  ENCRYPTION_KEY: 'test-only-encryption-key-32-characters',
  FB_APP_ID: 'test-app', FB_APP_SECRET: 'test-secret',
  FB_REDIRECT_URI: 'https://example.test/callback', META_GRAPH_API_VERSION: 'v25.0',
} });
replaceModule('@prisma/client', { PrismaClient: class {
  user = { findUnique: async () => null };
  instagramAccount = {
    findUnique: async ({ where }) => owners[where.igUserId] || null,
    findFirst: async ({ where }) => rows.find((row) => matchesWhere(row, where)) || null,
    create: async ({ data }) => {
      rowWrites.push({ op: 'create', data });
      const row = { id: `row-page-${data.pageId}`, ...data };
      rows.push(row);
      return { ...row };
    },
    update: async ({ where, data }) => {
      rowWrites.push({ op: 'update', where, data });
      const row = rows.find((candidate) => candidate.id === where.id && (!where.userId || candidate.userId === where.userId));
      if (!row) throw new Error('row not found');
      Object.assign(row, data);
      return { ...row };
    },
    upsert: async (args) => {
      writes.push(args);
      return { id: `row-${args.where.igUserId}`, ...args.create,
        ...(owners[args.where.igUserId] ? args.update : {}) };
    },
  };
} });
replaceModule('../dist/utils/instagram-api', {
  graphGetAll: async (path) => path === '/me/accounts' ? pages
    : path === '/me/businesses' ? [{ id: 'business1' }]
      : path === '/business1/owned_instagram_accounts' ? portfolio
        : path === '/business1/instagram_accounts' ? sharedPortfolio
          : ['/business1/owned_pages', '/business1/client_pages'].includes(path) ? businessPages : [],
  graphGet: async (path) => {
    if (graphError) throw graphError;
    if (path === '/debug_token') return { data: { granular_scopes: [] } };
    const page = pages.find(p => `/${p.id}` === path);
    if (page) return page.ig ? { instagram_business_account: { id: page.ig } } : {};
    if (path === '/page-crm') return { id: 'page-crm', name: 'UX code CRM', instagram_business_account: { id: 'ig-crm' } };
    if (path === '/ig-crm') return { id: 'ig-crm', username: 'uxcode_crm', name: 'UX Code CRM' };
    return { id: path.slice(1), username: `profile_${path.slice(1)}` };
  },
});
const { handleOAuthCallback: handleOAuthCallbackResult } = require('../dist/services/instagram/auth.service');
const { decrypt } = require('../dist/utils/secret-cipher').createSecretCipher('test-only-encryption-key-32-characters');
// Most tests only care about the saved accounts.
const handleOAuthCallback = async (...args) => (await handleOAuthCallbackResult(...args)).accounts;

beforeEach(() => {
  pages = [{ id: 'page1', name: 'Page One', ig: 'ig1', access_token: 'test-page-token' }];
  owners = {}; writes = []; rows = []; rowWrites = []; graphError = null; portfolio = []; sharedPortfolio = []; businessPages = [];
  global.fetch = async () => ({ ok: true, json: async () => ({ access_token: 'test-user-token' }) });
  console.info = () => {};
});
after(() => { global.fetch = originalFetch; console.info = originalInfo; });

test('a profile chosen in the Meta dialog is active immediately in the authorizing workspace', async () => {
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].userId, 'current');
  assert.equal(accounts[0].selectionPending, false);
  assert.equal(accounts[0].isActive, true);
  assert.notEqual(accounts[0].pageAccessToken, 'test-page-token');
});
test('reconnection keeps an active account active and uses upsert', async () => {
  owners.ig1 = { userId: 'current', isActive: true, selectionPending: false };
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(writes.length, 1);
  assert.equal(accounts[0].isActive, true);
  assert.equal(accounts[0].selectionPending, false);
});
test('previously shared disconnected or pending profiles require an explicit in-app selection', async () => {
  for (const state of [{ isActive: false, selectionPending: false }, { isActive: false, selectionPending: true }]) {
    owners.ig1 = { userId: 'current', ...state };
    writes = [];
    const accounts = await handleOAuthCallback('test-code', 'current');
    assert.equal(writes[0].update.isActive, false);
    assert.equal(writes[0].update.selectionPending, true);
    assert.equal(accounts[0].isActive, false);
    assert.equal(accounts[0].selectionPending, true);
  }
});

test('renewing an active profile does not reactivate another inactive asset returned by Meta', async () => {
  owners.ig1 = { userId: 'current', isActive: true, selectionPending: false };
  owners.ig2 = { userId: 'current', isActive: false, selectionPending: true };
  pages.push({ id: 'page2', name: 'Previously shared Page', ig: 'ig2' });
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.deepEqual(accounts.map(a => [a.igUserId, a.isActive, a.selectionPending]), [
    ['ig1', true, false], ['ig2', false, true],
  ]);
});

test('portfolio fallback discovery also preserves a previously inactive profile', async () => {
  pages = [];
  portfolio = [{ id: 'ig2', username: 'previous_profile' }];
  owners.ig2 = { userId: 'current', isActive: false, selectionPending: false };
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts[0].isActive, false);
  assert.equal(accounts[0].selectionPending, true);
  assert.equal(accounts[0].pageId, '');
});
test('another workspace produces a conflict, never a false missing-profile result', async () => {
  owners.ig1 = { userId: 'other', isActive: true, selectionPending: false };
  await assert.rejects(handleOAuthCallback('test-code', 'current'), /META_ACCOUNT_WORKSPACE_CONFLICT/);
  assert.equal(writes.length, 0);
});
test('a conflicting account does not block a new account in the same authorization', async () => {
  owners.ig1 = { userId: 'other', isActive: true, selectionPending: false };
  pages.push({ id: 'page2', name: 'Page Two', ig: 'ig2' });
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.deepEqual(accounts.map(a => a.igUserId), ['ig2']);
  assert.equal(writes.length, 1);
});
test('a Page with no linked Instagram is saved as a Facebook-only company with its own Page token', async () => {
  delete pages[0].ig;
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.equal(result.accounts.length, 1);
  const [row] = result.accounts;
  assert.equal(row.igUserId, null);
  assert.equal(row.igUsername, 'Page One');
  assert.equal(row.pageId, 'page1');
  assert.equal(row.pageName, 'Page One');
  assert.equal(row.authProvider, 'facebook');
  assert.equal(row.isActive, true);
  assert.equal(row.userId, 'current');
  // The Page token is stored encrypted, never the user token.
  assert.notEqual(row.pageAccessToken, 'test-page-token');
  assert.equal(decrypt(row.pageAccessToken), 'test-page-token');
  assert.deepEqual(result.skippedPages, []);
  assert.equal(result.ownershipConflicts, 0);
  assert.equal(writes.length, 0);
});

test('reconnecting a Facebook-only Page updates the same row instead of creating another', async () => {
  delete pages[0].ig;
  await handleOAuthCallbackResult('test-code', 'current');
  pages[0].access_token = 'renewed-page-token';
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.equal(rows.length, 1);
  assert.equal(result.accounts[0].id, 'row-page-page1');
  assert.equal(decrypt(rows[0].pageAccessToken), 'renewed-page-token');
  assert.deepEqual(rowWrites.map((write) => write.op), ['create', 'update']);
});

test('a Page without Instagram and without its own Page token stays skipped as no_page_token', async () => {
  pages = [{ id: 'page7', name: 'No Token Page' }];
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.deepEqual(result.accounts, []);
  assert.deepEqual(result.skippedPages, [{ id: 'page7', name: 'No Token Page', reason: 'no_page_token' }]);
  assert.equal(rows.length, 0);
});

test('a Facebook-only Page owned by another user is an ownership conflict, not a new row', async () => {
  rows.push({ id: 'row-other', userId: 'other', pageId: 'page2', igUserId: null, isActive: true });
  pages.push({ id: 'page2', name: 'LigueMe', access_token: 'token-2' });
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.deepEqual(result.accounts.map((account) => account.igUserId), ['ig1']);
  assert.equal(result.ownershipConflicts, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, 'other');
});

test('a Facebook-only row is upgraded in place when its Page later links an Instagram', async () => {
  rows.push({ id: 'row-fb', userId: 'current', pageId: 'page1', pageName: 'Page One', igUserId: null, igUsername: 'Page One', isActive: true, selectionPending: false });
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.equal(writes.length, 0, 'no new Instagram row is upserted');
  assert.equal(rows.length, 1);
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].id, 'row-fb');
  assert.equal(result.accounts[0].igUserId, 'ig1');
  assert.equal(result.accounts[0].igUsername, 'profile_ig1');
  assert.equal(result.accounts[0].pageId, 'page1');
  assert.equal(result.accounts[0].isActive, true);
  assert.equal(decrypt(result.accounts[0].pageAccessToken), 'test-page-token');
});

test('Pages without Instagram are saved next to the Instagram Page and are no longer skipped', async () => {
  pages.push({ id: 'page2', name: 'LigueMe', access_token: 'token-2' }, { id: 'page3', name: 'Other Page', access_token: 'token-3' });
  const result = await handleOAuthCallbackResult('test-code', 'current');
  assert.deepEqual(result.accounts.map(a => [a.igUserId, a.pageName]), [['ig1', 'Page One'], [null, 'LigueMe'], [null, 'Other Page']]);
  assert.deepEqual(result.skippedPages, []);
});

test('a linked Instagram without a readable username is skipped as instagram_unreadable', async () => {
  pages = [{ id: 'page9', name: 'Broken', ig: 'ig9', access_token: 'token-9' }];
  const graph = require.cache[require.resolve('../dist/utils/instagram-api')].exports;
  const original = graph.graphGet;
  graph.graphGet = async (path, ...rest) => path === '/ig9' ? { id: 'ig9' } : original(path, ...rest);
  try {
    const result = await handleOAuthCallbackResult('test-code', 'current');
    assert.deepEqual(result.accounts, []);
    assert.deepEqual(result.skippedPages, [{ id: 'page9', name: 'Broken', reason: 'instagram_unreadable' }]);
  } finally { graph.graphGet = original; }
});

test('an unreadable portfolio asset is skipped without aborting the callback', async () => {
  portfolio = [{ id: 'ig-bad', name: 'Bad asset' }, { id: 'ig2', username: 'other_profile' }];
  const graph = require.cache[require.resolve('../dist/utils/instagram-api')].exports;
  const original = graph.graphGet;
  graph.graphGet = async (path, ...rest) => { if (path === '/ig-bad') throw new Error('boom'); return original(path, ...rest); };
  try {
    const result = await handleOAuthCallbackResult('test-code', 'current');
    assert.deepEqual(result.accounts.map(a => a.igUserId).sort(), ['ig1', 'ig2']);
    assert.deepEqual(result.skippedPages, [{ id: 'ig-bad', name: 'Bad asset', reason: 'graph_error' }]);
  } finally { graph.graphGet = original; }
});
test('Graph failures are not returned as an empty successful discovery', async () => {
  graphError = new Error('Graph permission failure');
  await assert.rejects(handleOAuthCallback('test-code', 'current'), /Graph permission failure/);
  assert.equal(writes.length, 0);
});

test('portfolio-only Instagram is discoverable without an invented Facebook Page', async () => {
  pages = [];
  portfolio = [{ id: 'ig2', username: 'other_profile' }];
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].igUserId, 'ig2');
  assert.equal(accounts[0].pageId, '');
  assert.equal(accounts[0].selectionPending, false);
});

test('Instagram assets shared with a Business Portfolio are discovered even when not owned by it', async () => {
  pages = [];
  sharedPortfolio = [{ id: 'ig-crm', username: 'uxcode_crm', name: 'UX Code CRM' }];
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].igUserId, 'ig-crm');
  assert.equal(accounts[0].igUsername, 'uxcode_crm');
  assert.equal(accounts[0].igName, 'UX Code CRM');
  assert.equal(accounts[0].pageId, '');
  assert.equal(accounts[0].isActive, true);
});

test('a Page shared with a Business Portfolio is discovered and linked to its Instagram profile', async () => {
  pages = [];
  businessPages = [{ id: 'page-crm', name: 'UX code CRM' }];
  sharedPortfolio = [{ id: 'ig-crm', username: 'uxcode_crm', name: 'UX Code CRM' }];
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].igUsername, 'uxcode_crm');
  assert.equal(accounts[0].pageId, 'page-crm');
  assert.equal(accounts[0].pageName, 'UX code CRM');
});

test('matching Page names never establish a portfolio account relationship', async () => {
  pages = [{ id: 'unrelated', name: 'other_profile' }];
  portfolio = [{ id: 'ig2', username: 'other_profile' }, { id: 'ig2', username: 'other_profile' }];
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].pageId, '');
  assert.equal(writes.length, 1);
});

test('verified Page association wins over duplicate portfolio discovery', async () => {
  portfolio = [{ id: 'ig1', username: 'profile_ig1' }];
  const accounts = await handleOAuthCallback('test-code', 'current');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].pageId, 'page1');
  assert.equal(writes.length, 1);
});
