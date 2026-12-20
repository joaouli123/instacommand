const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// GET /api/accounts/meta-skipped-pages, with prisma and services mocked.
const mock = (name, exports) => { require.cache[require.resolve(name)] = { exports }; };
let server, base, stored;
before(async () => {
  mock('../dist/lib/prisma', { getPrisma: () => ({
    user: { findUnique: async ({ where }) => (where.id === 'current' ? stored : null) },
  }) });
  mock('../dist/middleware/auth', { authenticate: (req, _res, next) => { req.user = { id: 'current' }; next(); } });
  mock('../dist/services/instagram/auth.service', {});
  mock('../dist/services/account-sync.service', {});
  mock('../dist/services/x.service', {});
  mock('../dist/services/youtube.service', {});
  mock('../dist/services/workspace-links', {});
  mock('../dist/services/tiktok.service', {});
  const app = express();
  app.use('/accounts', require('../dist/routes/accounts.routes').default);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/accounts`;
});
after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

test('returns the Page names from an authorization in the last hour', async () => {
  stored = { lastMetaSkippedPagesAt: new Date(Date.now() - 5 * 60 * 1000), lastMetaSkippedPages: [{ id: 'p2', name: 'LigueMe', reason: 'no_instagram' }] };
  const body = await (await fetch(`${base}/meta-skipped-pages`)).json();
  assert.deepEqual(body.pages, [{ id: 'p2', name: 'LigueMe', reason: 'no_instagram' }]);
  assert.ok(body.authorizedAt);
});

test('an older or missing list is returned as empty', async () => {
  stored = { lastMetaSkippedPagesAt: new Date(Date.now() - 2 * 60 * 60 * 1000), lastMetaSkippedPages: [{ id: 'p2', name: 'LigueMe', reason: 'no_instagram' }] };
  assert.deepEqual((await (await fetch(`${base}/meta-skipped-pages`)).json()).pages, []);
  stored = { lastMetaSkippedPagesAt: null, lastMetaSkippedPages: null };
  assert.deepEqual((await (await fetch(`${base}/meta-skipped-pages`)).json()), { pages: [], authorizedAt: null });
});
