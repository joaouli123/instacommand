const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const accountsPage = read('app/accounts/page.tsx');
const en = read('lib/locales/en-accounts.ts');

test('Instagram Login return names the account and offers adding another one', () => {
  assert.match(accountsPage, /params\.get\("username"\)/);
  assert.match(accountsPage, /@\{username\} conectada pelo Instagram/);
  assert.match(accountsPage, /reason === "instagram_same_account"/);
  // The add-another action calls Instagram Login again, in the dialog and after a return.
  const actions = accountsPage.match(/onClick=\{connectInstagramLogin\}[^<]*<Plus[^>]*\/>\{t\("Adicionar outra conta do Instagram"\)\}/g) || [];
  assert.ok(actions.length >= 2);
  // The dialog no longer promises a username/password form.
  assert.doesNotMatch(accountsPage, /usuário e a senha do Instagram/);
  assert.match(accountsPage, /saia do instagram\.com neste navegador/);
});

test('skipped Facebook Pages are read from the API, never from the URL', () => {
  assert.match(accountsPage, /params\.get\("skipped_pages"\)/);
  assert.match(accountsPage, /api\.getMetaSkippedPages\(\)/);
  assert.match(accountsPage, /reason === "pages_not_added"/);
  assert.match(read('lib/api.ts'), /\/accounts\/meta-skipped-pages/);
});

test('every new accounts string has an English translation', () => {
  for (const key of [
    'Adicionar outra conta do Instagram',
    '@{username} conectada pelo Instagram. Importando publicações e métricas…',
    '{count} Página(s) do Facebook não foram adicionadas',
    'Nenhuma conta nova foi adicionada',
  ]) assert.ok(en.includes(JSON.stringify(key)), key);
  const keys = [...accountsPage.matchAll(/\bt\("([^"]+)"/g)].map((match) => match[1]);
  for (const key of keys.filter((k) => /Instagram|Página/.test(k))) assert.ok(en.includes(`"${key}"`), `missing EN: ${key}`);
});
