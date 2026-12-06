const { test } = require('node:test');
const assert = require('node:assert/strict');
const { truncateText, wellFormedText, wellFormedJson } = require('../dist/utils/safe-text');

const isWellFormed = (text) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

test('truncateText never splits an emoji in half', () => {
  const text = `abc${'\u{1F680}'}def`; // rocket = 2 UTF-16 units at index 3-4
  assert.equal(truncateText(text, 4), 'abc');
  assert.equal(truncateText(text, 5), `abc${'\u{1F680}'}`);
  assert.equal(truncateText(text, 4, '…'), 'abc…');
  assert.equal(truncateText(text, 5, '…'), 'abc…');
  assert.equal(truncateText('curto', 10), 'curto');
  for (let max = 0; max <= text.length; max += 1) assert.ok(isWellFormed(truncateText(text, max, '…')));
});

test('wellFormedText replaces lone surrogates only', () => {
  assert.equal(wellFormedText('oi \uD83D'), 'oi �');
  assert.equal(wellFormedText('\uDE80 oi'), '� oi');
  assert.equal(wellFormedText(`ok ${'\u{1F680}'}`), `ok ${'\u{1F680}'}`);
});

test('wellFormedJson cleans nested strings so JSON stays strict-parser safe', () => {
  const value = { posts: [{ caption: 'texto \uD83D', likes: 3 }], name: 'ok' };
  const clean = wellFormedJson(value);
  assert.deepEqual(clean, { posts: [{ caption: 'texto �', likes: 3 }], name: 'ok' });
  assert.ok(!JSON.stringify(clean).includes('\\ud83d'));
});
