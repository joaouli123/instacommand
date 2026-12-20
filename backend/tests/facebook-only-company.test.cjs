const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// A Facebook-only company is an InstagramAccount row with igUserId null: a
// Facebook Page without a linked Instagram. Instagram paths must never call
// the Instagram API for it, and the Facebook paths verify the Page itself.
require.cache[require.resolve('../dist/config/env')] = { exports: { env: {
  MEDIA_PUBLIC_URL: 'https://media.example.test/uploads', FRONTEND_URL: 'https://app.example.test',
} } };
let accounts, graphCalls, graphWrites, accountUpdates, scheduled, scheduledUpdates, dispatchWhere, queued;
const clone = (value) => structuredClone(value);
require.cache[require.resolve('@prisma/client')] = { exports: { MediaType: { IMAGE: 'IMAGE', REEL: 'REEL', CAROUSEL: 'CAROUSEL', STORY: 'STORY' }, PrismaClient: class {
  instagramAccount = {
    findUnique: async ({ where }) => (accounts[where.id] ? clone(accounts[where.id]) : null),
    findMany: async ({ where, cursor }) => {
      dispatchWhere = where;
      if (cursor) return [];
      return Object.values(accounts)
        .filter((row) => row.isActive && (!where.igUserId || row.igUserId !== where.igUserId.not))
        .map((row) => ({ id: row.id, userId: row.userId, lastSyncAt: null, user: { preferences: null } }));
    },
    update: async ({ where, data }) => { accountUpdates.push({ where, data }); return { ...accounts[where.id], ...data }; },
  };
  publishedPost = {
    findMany: async () => [],
    create: async ({ data }) => ({ id: 'published', ...data }),
    findUnique: async () => null,
  };
  scheduledPost = {
    findUnique: async () => clone(scheduled),
    updateMany: async ({ where, data }) => {
      if (scheduled.status !== where.status || +scheduled.updatedAt !== +where.updatedAt) return { count: 0 };
      Object.assign(scheduled, data, { updatedAt: new Date(+scheduled.updatedAt + 1) });
      return { count: 1 };
    },
    update: async ({ data }) => { scheduledUpdates.push(data); Object.assign(scheduled, data); return clone(scheduled); },
  };
} } };
require.cache[require.resolve('../dist/utils/instagram-api')] = { exports: {
  graphGet: async (path, token, params) => {
    graphCalls.push({ path, token, params });
    if (path === '/page-fb') return { id: 'page-fb', name: 'LigueMe' };
    if (path === '/page-other') return { id: 'somewhere-else' };
    return {};
  },
  graphGetAllWithStatus: async (path) => { graphCalls.push({ path }); return { items: [], complete: true }; },
  graphPost: async (path, token, params) => { graphWrites.push({ path, params }); return { id: 'photo-1' }; },
} };
require.cache[require.resolve('../dist/services/instagram/auth.service')] = { exports: {
  getDecryptedToken: async () => 'page-token',
  refreshExpiringInstagramLoginTokens: async () => ({ checked: 0, refreshed: 0, failed: 0 }),
} };
require.cache[require.resolve('../dist/services/notifications.service')] = { exports: {
  notifyPublishFailure: async () => {},
  maybeNotifyEngagement: async () => {},
  createWeeklyReportNotification: async () => {},
} };
let workerProcessor;
require.cache[require.resolve('bullmq')] = { exports: { Worker: class { constructor(_name, processor) { workerProcessor = processor; } } } };
require.cache[require.resolve('../dist/config/redis')] = { exports: { redisConnection: {} } };
require.cache[require.resolve('../dist/services/scheduler.service')] = { exports: { insightsQueue: { addBulk: async (jobs) => { queued.push(...jobs); } } } };

const { verifyFacebookPageLink } = require('../dist/services/instagram/facebook-link.service');
const insights = require('../dist/services/instagram/insights.service');
const { publishPost, publishFacebookPost } = require('../dist/services/instagram/publish.service');
const { setupCollectInsightsWorker } = require('../dist/jobs/collectInsights.job');
const { hasInstagram, accountKind, isFacebookOnly } = require('../dist/services/instagram/account-kind');

const facebookOnly = { id: 'fb', userId: 'user', igUserId: null, igUsername: 'LigueMe', pageId: 'page-fb', pageName: 'LigueMe', isActive: true, authProvider: 'facebook' };
const instagramRow = { id: 'ig', userId: 'user', igUserId: 'ig1', igUsername: 'uxcode', pageId: 'page-ig', isActive: true, authProvider: 'facebook' };

beforeEach(() => {
  accounts = { fb: clone(facebookOnly), ig: clone(instagramRow) };
  graphCalls = []; graphWrites = []; accountUpdates = []; scheduledUpdates = []; queued = []; dispatchWhere = null;
  scheduled = { id: 'post', status: 'SCHEDULED', updatedAt: new Date('2026-01-01'), scheduledFor: new Date(Date.now() - 60_000),
    accountId: 'fb', userId: 'user', account: clone(facebookOnly), mediaType: 'IMAGE',
    mediaUrls: ['https://example.test/image.jpg'], caption: 'Fixture', platforms: ['INSTAGRAM'] };
});

test('account kind: only an explicit null igUserId is a Facebook-only company', () => {
  assert.equal(hasInstagram(facebookOnly), false);
  assert.equal(accountKind(facebookOnly), 'facebook_page');
  assert.equal(isFacebookOnly(facebookOnly), true);
  assert.equal(accountKind(instagramRow), 'instagram');
  assert.equal(isFacebookOnly({ id: 'legacy' }), false);
});

test('verifyFacebookPageLink checks the Page itself for a Facebook-only company', async () => {
  assert.deepEqual(await verifyFacebookPageLink('page-fb', null, 'page-token'), { id: 'page-fb', name: 'LigueMe' });
  assert.deepEqual(graphCalls.map((call) => [call.path, call.params.fields]), [['/page-fb', 'id,name']]);
});

test('verifyFacebookPageLink fails closed for a Facebook-only company when the Page id differs or is missing', async () => {
  await assert.rejects(verifyFacebookPageLink('page-other', null, 'page-token'), /não confirmou o acesso/);
  graphCalls = [];
  await assert.rejects(verifyFacebookPageLink('', null, 'page-token'), /Reconecte a Página/);
  assert.equal(graphCalls.length, 0);
  // An empty (not null) Instagram id is still a broken Instagram row.
  await assert.rejects(verifyFacebookPageLink('page-fb', '', 'page-token'), /confirmada para este Instagram/);
  assert.equal(graphCalls.length, 0);
});

test('profile sync of a Facebook-only company calls no Instagram endpoint and marks it synced', async () => {
  const result = await insights.saveProfileSnapshot('fb');
  assert.equal(result.facebookOnly, true);
  assert.equal(result.importedMedia, 0);
  assert.deepEqual(graphCalls, []);
  assert.equal(accountUpdates.length, 1);
  assert.ok(accountUpdates[0].data.lastSyncAt instanceof Date);
  assert.deepEqual(Object.keys(accountUpdates[0].data), ['lastSyncAt']);
  assert.deepEqual(await insights.syncAccountMedia('fb'), { importedMedia: 0, mediaInsightsAvailable: false, removedMedia: 0, snapshotComplete: true });
  assert.deepEqual(await insights.syncAccountStories('fb'), { available: false, importedStories: 0 });
  assert.equal(await insights.savePostInsights('fb'), undefined);
  assert.deepEqual(graphCalls, []);
});

test('the insights collector never queues Facebook-only companies and its job skips them', async () => {
  setupCollectInsightsWorker();
  const originalLog = console.log;
  console.log = () => {};
  try {
    await workerProcessor({ name: 'dispatch', data: {} });
  } finally { console.log = originalLog; }
  assert.deepEqual(dispatchWhere.igUserId, { not: null });
  assert.deepEqual(queued.map((job) => job.data.accountId), ['ig']);
  await workerProcessor({ name: 'collect-account', data: { accountId: 'fb' } });
  assert.deepEqual(graphCalls, []);
});

test('publishing to INSTAGRAM on a Facebook-only company fails with a clear message and no remote call', async () => {
  await assert.rejects(publishPost('post', {}), /só uma Página do Facebook/);
  assert.equal(scheduled.status, 'FAILED');
  assert.match(scheduled.errorMessage, /Desmarque o Instagram/);
  assert.deepEqual(graphCalls, []);
  assert.deepEqual(graphWrites, []);
});

test('publishing to FACEBOOK on a Facebook-only company verifies the Page and posts to it', async () => {
  const id = await publishFacebookPost({ account: { pageId: 'page-fb', igUserId: null }, mediaType: 'IMAGE', mediaUrls: ['https://example.test/image.jpg'], caption: 'Oi' }, 'page-token');
  assert.equal(id, 'photo-1');
  assert.deepEqual(graphCalls.map((call) => call.params.fields), ['id,name']);
  assert.deepEqual(graphWrites.map((write) => write.path), ['/page-fb/photos']);
});
