// Accounts connected with Business Login for Instagram (authProvider
// "instagram") have pageId "" and an IG token for graph.instagram.com.
// Features that only exist with Facebook Login must fail with a clear 400
// before any Graph request, and supported ones must use Instagram endpoints.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const IG_TOKEN = 'IGtest-token';
const FB_TOKEN = 'EAAtest-token';
let token, account, scopes, gets, posts, tokenReads;

require.cache[require.resolve('../dist/config/env')] = { exports: { env: {
  WEBHOOK_VERIFY_TOKEN: 'test-verify', FB_APP_SECRET: 'fb-secret', INSTAGRAM_APP_SECRET: 'ig-secret',
  BACKEND_URL: 'https://api.example.test', MEDIA_PUBLIC_URL: 'https://media.example.test/uploads', FRONTEND_URL: 'https://app.example.test',
} } };
require.cache[require.resolve('../dist/config/redis')] = { exports: { redisConnection: {} } };
require.cache[require.resolve('bullmq')] = { exports: { Queue: class { async add() {} } } };
require.cache[require.resolve('@prisma/client')] = { exports: { PrismaClient: class {
  instagramAccount = {
    findFirst: async ({ where }) => account && (!where.userId || where.userId === account.userId) ? account : null,
    findUnique: async () => account,
  };
  automationExecution = { findFirst: async () => null };
  hashtagSearch = { findFirst: async () => null };
} } };
require.cache[require.resolve('../dist/services/ai.service')] = { exports: {} };
require.cache[require.resolve('../dist/services/notifications.service')] = { exports: {} };
require.cache[require.resolve('../dist/services/instagram/auth.service')] = { exports: {
  getDecryptedToken: async () => { tokenReads++; return token; },
  getInstagramGrantedPermissions: async () => scopes,
} };
require.cache[require.resolve('../dist/utils/instagram-api')] = { exports: {
  isInstagramLoginToken: value => typeof value === 'string' && value.startsWith('IG'),
  graphGet: async (path, usedToken, params) => { gets.push({ path, params }); return { data: [] }; },
  graphPost: async (path, usedToken, params) => { posts.push({ path, params }); return { success: true, message_id: 'mid-1', id: 'id-1' }; },
  graphDelete: async () => ({ success: true }),
} };

const capabilities = require('../dist/services/instagram/instagram-login-capabilities');
const { searchInstagramLocations } = require('../dist/services/instagram/locations.service');
const { getCompetitorProfile, getCompetitorRecentPosts } = require('../dist/services/instagram/discovery.service');
const { searchHashtag } = require('../dist/services/trends.service');
const { resolveCommenterAvatars } = require('../dist/services/instagram/community.service');
const { createMediaContainer } = require('../dist/services/instagram/publish.service');
const { verifyFacebookPageLink } = require('../dist/services/instagram/facebook-link.service');
const { getFacebookReport } = require('../dist/services/facebook-report.service');
const { subscribeInstagramAccountToWebhooks } = require('../dist/services/automation.service');
const { sendAutomationResponse } = require('../dist/services/automation-platform');

beforeEach(() => {
  token = IG_TOKEN;
  account = { id: 'account', userId: 'owner', igUserId: 'ig-1', igUsername: 'perfil', pageId: '', authProvider: 'instagram' };
  scopes = ['instagram_business_basic', 'instagram_business_manage_comments', 'instagram_business_manage_messages', 'instagram_manage_comments', 'instagram_manage_messages'];
  gets = []; posts = []; tokenReads = 0;
});

const isBadRequest = (pattern) => (error) => error.statusCode === 400 && pattern.test(error.message);

test('capabilities list what an Instagram-login account cannot use', () => {
  assert.deepEqual(capabilities.instagramLoginUnavailableFeatures(account),
    ['facebook_page', 'business_discovery', 'hashtag_search', 'location_search', 'audio', 'product_tags']);
  assert.deepEqual(capabilities.instagramLoginUnavailableFeatures({ authProvider: 'facebook', pageId: 'page-1' }), []);
  assert.equal(capabilities.isInstagramLoginTokenValue(IG_TOKEN), true);
  assert.equal(capabilities.isInstagramLoginTokenValue(FB_TOKEN), false);
  assert.throws(() => capabilities.assertTokenSupports(IG_TOKEN, 'hashtag_search'), isBadRequest(/hashtags/));
  assert.doesNotThrow(() => capabilities.assertTokenSupports(FB_TOKEN, 'hashtag_search'));
});

test('location search answers "unavailable" without calling /pages/search', async () => {
  const result = await searchInstagramLocations(IG_TOKEN, 'Sao Paulo');
  assert.equal(result.unavailable, true);
  assert.deepEqual(result.items, []);
  assert.match(result.message, /Instagram/);
  assert.equal(gets.length, 0);
});

test('competitor lookups (business_discovery) stop before any request', async () => {
  await assert.rejects(getCompetitorProfile('ig-1', 'outro', IG_TOKEN), isBadRequest(/concorrentes/));
  await assert.rejects(getCompetitorRecentPosts('ig-1', 'outro', IG_TOKEN), isBadRequest(/concorrentes/));
  assert.equal(gets.length, 0);
});

test('hashtag search stops before /ig_hashtag_search', async () => {
  await assert.rejects(searchHashtag('cafe', 'account', { force: true }), isBadRequest(/hashtags/));
  assert.equal(gets.length, 0);
});

test('commenter avatars skip business_discovery for Instagram-login tokens', async () => {
  const result = await resolveCommenterAvatars('ig-1', IG_TOKEN, ['alguem']);
  assert.equal(result.size, 0);
  assert.equal(gets.length, 0);
});

test('Reels with a licensed audio fail clearly before any upload', async () => {
  await assert.rejects(createMediaContainer('ig-1', IG_TOKEN, 'REEL', ['https://media.example.test/uploads/v.mp4'], 'legenda', { audioId: '123' }), isBadRequest(/Músicas/));
  assert.equal(posts.length, 0);
});

test('Facebook Page features never call /<empty>/... and answer 400', async () => {
  await assert.rejects(verifyFacebookPageLink('', 'ig-1', IG_TOKEN), isBadRequest(/Página do Facebook/));
  await assert.rejects(getFacebookReport('owner', 'account', 30), isBadRequest(/Página do Facebook/));
  assert.equal(tokenReads, 0);
  assert.equal(gets.length, 0);
});

test('webhook subscription uses /me/subscribed_apps without pages_manage_metadata', async () => {
  await subscribeInstagramAccountToWebhooks('owner', 'account');
  assert.deepEqual(posts, [{ path: '/me/subscribed_apps', params: { subscribed_fields: 'comments,messages' } }]);
  scopes = ['instagram_business_manage_comments'];
  await subscribeInstagramAccountToWebhooks('owner', 'account');
  assert.equal(posts[1].params.subscribed_fields, 'comments');
  assert.equal(gets.length, 0);
});

test('direct messages go to /<IG_ID>/messages, never through a Page', async () => {
  const automationAccount = { id: 'account', userId: 'owner', platform: 'INSTAGRAM', externalId: 'ig-1', username: 'perfil', pageId: '', igUserId: 'ig-1' };
  await sendAutomationResponse(automationAccount, { senderId: 'sender-1' }, 'Olá!');
  assert.deepEqual(posts, [{ path: '/ig-1/messages', params: { recipient: { id: 'sender-1' }, message: { text: 'Olá!' } } }]);
  assert.equal(gets.length, 0);
  await sendAutomationResponse(automationAccount, { commentId: 'comment-1' }, 'Obrigado!');
  assert.deepEqual(posts[1], { path: '/comment-1/replies', params: { message: 'Obrigado!' } });
});

test('webhook route accepts payloads signed with the Instagram app secret', async () => {
  const express = require('express');
  const app = express();
  app.use(express.json({ verify: (req, res, buffer) => { req.rawBody = buffer; } }));
  app.use('/webhooks', require('../dist/routes/instagram-webhook.routes').default);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const originalInfo = console.info;
  console.info = () => {};
  try {
    const url = `http://127.0.0.1:${server.address().port}/webhooks/instagram`;
    const payload = JSON.stringify({ object: 'instagram', entry: [{ id: 'ig-1', time: 1, changes: [] }] });
    const send = secret => fetch(url, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`,
    }, body: payload });
    assert.equal((await send('ig-secret')).status, 200);
    assert.equal((await send('fb-secret')).status, 200);
    assert.equal((await send('wrong-secret')).status, 401);
  } finally {
    console.info = originalInfo;
    await new Promise(resolve => server.close(resolve));
  }
});
