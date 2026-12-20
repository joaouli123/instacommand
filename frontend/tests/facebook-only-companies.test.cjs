const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// A Facebook-only company is a Facebook Page without a linked Instagram
// (kind "facebook_page", igUserId null). It shows the Page name with a
// Facebook badge and never offers Instagram-only actions.
const read = (file) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'require', ts.transpileModule(read('lib/company.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports, require);
const { isFacebookOnlyCompany, companyLabel, companyInitial } = mod.exports;

test('company helpers tell Facebook-only companies from Instagram ones', () => {
  const page = { kind: 'facebook_page', igUserId: null, igUsername: 'LigueMe', pageName: 'LigueMe' };
  const instagram = { kind: 'instagram', igUserId: 'ig1', igUsername: 'uxcode', pageName: 'UX Code' };
  assert.equal(isFacebookOnlyCompany(page), true);
  assert.equal(isFacebookOnlyCompany({ igUserId: null, igUsername: 'X' }), true);
  assert.equal(isFacebookOnlyCompany(instagram), false);
  // Older payloads without the field are Instagram companies.
  assert.equal(isFacebookOnlyCompany({ igUsername: 'legacy' }), false);
  assert.equal(isFacebookOnlyCompany(null), false);
  assert.equal(companyLabel(page), 'LigueMe');
  assert.equal(companyLabel(instagram), '@uxcode');
  assert.equal(companyLabel(undefined, 'empresa'), 'empresa');
  assert.equal(companyInitial(page), 'L');
  assert.equal(companyInitial(instagram), 'U');
});

test('the company switcher and accounts page show the Page name with a Facebook badge', () => {
  const header = read('components/layout/Header.tsx');
  assert.match(header, /companyLabel\(acc\)/);
  assert.match(header, /isFacebookOnlyCompany\(acc\) && <span[^>]*>\{t\('Só Facebook'\)\}/);
  const accounts = read('app/accounts/page.tsx');
  assert.match(accounts, /<SiFacebook size=\{12\} \/>\{t\("Só Facebook"\)\}/);
  // The AI profile audit reads Instagram bio and captions: hidden for a Page.
  assert.match(accounts, /\{!isFacebookOnlyCompany\(account\) && <Button variant="outline" onClick=\{\(\) => analyzeAccount\(account\)\}/);
});

test('the composer preselects Facebook and never offers Instagram for a Facebook-only company', () => {
  const composer = read('app/composer/page.tsx');
  assert.match(composer, /isFacebookOnlyCompany\(initialAccount\) \? "FACEBOOK" : "INSTAGRAM"/);
  assert.match(composer, /\.\.\.\(selectedAccount && !selectedIsFacebookOnly \? \["INSTAGRAM"\] : \[\]\)/);
  assert.match(composer, /platform === "INSTAGRAM" \? !facebookOnly/);
  assert.match(composer, /platforms\.includes\("INSTAGRAM"\) && selectedIsFacebookOnly/);
});

test('Instagram-only screens explain instead of calling the Instagram API', () => {
  assert.match(read('app/analytics/page.tsx'), /<TabsTrigger value="instagram" disabled=\{facebookOnly\}/);
  assert.match(read('components/dashboard/InstagramAnalytics.tsx'), /if \(!activeAccountId \|\| activeIsFacebookOnly\)/);
  assert.match(read('app/community/page.tsx'), /facebookOnly && network === "INSTAGRAM"/);
  assert.match(read('app/competitors/page.tsx'), /network === "INSTAGRAM" && isFacebookOnlyCompany\(activeAccount\)/);
  assert.match(read('app/trends/page.tsx'), /if \(isFacebookOnlyCompany\(activeAccount\)\) return/);
  assert.match(read('app/automations/page.tsx'), /platform === "INSTAGRAM" && isFacebookOnlyCompany\(activeAccount\)/);
  assert.match(read('app/report/page.tsx'), /const includeInstagram = networks\.INSTAGRAM && !facebookOnly/);
});

test('every new Facebook-only string has an English translation', () => {
  const en = ['en-common', 'en-accounts', 'en-analytics', 'en-community', 'en-automations', 'en-composer']
    .map((name) => read(`lib/locales/${name}.ts`)).join('\n');
  for (const key of [
    'Só Facebook', 'Alternar empresa', 'Empresa ativa {name}', 'Visão real de {name}',
    'Desconectar {name}?', '{name} foi desconectada', '{count} Página(s) do Facebook não foram adicionadas',
    'Esta empresa é só uma Página do Facebook', 'Abrir comentários do Facebook', 'Abrir automações do Facebook',
    'Esta empresa é só uma Página do Facebook, sem Instagram vinculado. Desmarque o Instagram e publique no Facebook.',
  ]) assert.ok(en.includes(JSON.stringify(key)), `missing EN: ${key}`);
});
