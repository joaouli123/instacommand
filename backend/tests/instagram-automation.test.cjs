const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateAiOutput } = require('../dist/services/ai-output');
const { parseInstagramWebhookEvents } = require('../dist/services/instagram-webhook-parser');
const { hasKeywordMatch, isAddressedToSomeoneElse, matchesEvent, prefersConversation } = require('../dist/services/automation-logic');

test('automation matching is case-insensitive, keywords match whole words, and network-specific', () => {
  assert.equal(hasKeywordMatch({ trigger: 'COMMENT_ANY', keywords: [] }, ''), true);
  assert.equal(hasKeywordMatch({ trigger: 'MESSAGE_KEYWORD', keywords: ['preço', 'agenda'] }, 'Qual o PREÇO?'), true);
  assert.equal(hasKeywordMatch({ trigger: 'COMMENT_KEYWORD', keywords: ['orçamento'] }, 'Oi, tudo bem?'), false);
  const app = { trigger: 'COMMENT_KEYWORD', keywords: ['app', 'eu quero'] };
  for (const text of ['APP', 'app!', 'quero o app🔥', 'Apps', 'Eu quero 😍']) assert.equal(hasKeywordMatch(app, text), true, text);
  for (const text of ['me chama no whatsapp', 'aplicativo ruim', 'apprender', '']) assert.equal(hasKeywordMatch(app, text), false, text);
  assert.equal(matchesEvent('COMMENT_KEYWORD', 'COMMENT_ANY'), true);
  assert.equal(matchesEvent('MESSAGE_ANY', 'COMMENT_ANY'), false);
});

test('Instagram webhook parser maps only inbound comment and text-message events', () => {
  const events = parseInstagramWebhookEvents({ entry: [{
    id: 'ig-account-1',
    changes: [
      { field: 'comments', value: { id: 'comment-1', text: 'Oi', from: { id: 'person-1', username: 'ana' }, media: { id: 'media-1' }, timestamp: 1_790_000_000_000 } },
      { field: 'comments', value: { id: 'own-comment', text: 'Minha resposta', from: { id: 'ig-account-1' }, media: { id: 'media-1' } } },
      { field: 'mentions', value: { id: 'ignored' } },
      { field: 'comments', value: { id: 'no-text' } },
    ],
    messaging: [
      { sender: { id: 'person-2' }, timestamp: 1_790_000_000_100, message: { mid: 'message-1', text: 'Olá' } },
      { sender: { id: 'business' }, message: { mid: 'echo-1', text: 'echo', is_echo: true } },
      { sender: { id: 'person-3' }, timestamp: 1_790_000_001, message: { mid: 'attachment-1', attachments: [{ type: 'image' }] } },
    ],
  }] });

  assert.equal(events.length, 3);
  assert.deepEqual(events[0], {
    accountIgId: 'ig-account-1', eventKey: 'ig-account-1:comment:comment-1', type: 'COMMENT_ANY',
    senderId: 'person-1', senderUsername: 'ana', text: 'Oi', mediaId: 'media-1', commentId: 'comment-1', timestamp: 1_790_000_000_000,
  });
  assert.equal(events[1].eventKey, 'ig-account-1:message:message-1');
  assert.equal(events[1].type, 'MESSAGE_ANY');
  assert.equal(events[1].senderId, 'person-2');
  assert.equal(events[2].text, '[Mensagem com mídia]');
  assert.equal(events[2].timestamp, 1_790_000_001_000);
});

test('Instagram comment webhooks without value.timestamp take the event time from entry.time', () => {
  const [event] = parseInstagramWebhookEvents({ object: 'instagram', entry: [{
    id: 'ig-account-1', time: 1_790_000_000,
    changes: [{ field: 'comments', value: { id: 'comment-2', text: 'App', from: { id: 'person-1', username: 'ana' }, media: { id: 'media-1', media_product_type: 'REELS' } } }],
  }] });
  assert.equal(event.commentId, 'comment-2');
  assert.equal(event.timestamp, 1_790_000_000_000);
});

test('AI automation reply output requires an escalation decision and reason', () => {
  const safe = { response: 'Oi! Posso ajudar.', shouldEscalate: false, reason: '' };
  assert.deepEqual(validateAiOutput('automation-reply', safe), safe);
  assert.throws(() => validateAiOutput('automation-reply', { response: 'Oi', shouldEscalate: 'no', reason: '' }));
  assert.throws(() => validateAiOutput('automation-reply', { response: '', shouldEscalate: false, reason: '' }));
});

test('long comments prefer a conversation and replies between followers are recognised', () => {
  assert.equal(prefersConversation('Quero o app'), false);
  assert.equal(prefersConversation('quem acha ruim que crie um app e invista em divulgação para ver'), true);
  assert.equal(isAddressedToSomeoneElse('@fulano concordo', 'ux.move'), true);
  assert.equal(isAddressedToSomeoneElse('@ux.move não veio nada', 'ux.move'), false);
  assert.equal(isAddressedToSomeoneElse('@fulano olha a @UX.Move', 'ux.move'), false);
  assert.equal(isAddressedToSomeoneElse('gostei', 'ux.move'), false);
});
