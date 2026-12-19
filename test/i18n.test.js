'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeT, normalizeLang, translateMessage, categoryLabel, reportCategoryLabel } = require('../src/i18n');
const views = require('../src/views');

test('normalizeLang accepts only ja/en and defaults to ja', () => {
  assert.equal(normalizeLang('en'), 'en');
  assert.equal(normalizeLang('ja'), 'ja');
  assert.equal(normalizeLang('fr'), 'ja');
  assert.equal(normalizeLang(undefined), 'ja');
});

test('dictionary falls back to Japanese for missing keys', () => {
  const tEn = makeT('en');
  assert.equal(tEn('navLogin'), 'Log in');
  assert.equal(tEn('heroTitle'), 'Even one fan is<br>enough to earn here.');
  const tJa = makeT('ja');
  assert.match(tJa('heroTitle'), /ファンが1人でもいれば/);
  // Japanese UI keeps the JPY note empty; English shows it.
  assert.equal(tJa('jpyNote'), '');
  assert.match(tEn('jpyNote'), /Japanese yen \(JPY\)/);
});

test('server messages translate only in English mode', () => {
  assert.equal(translateMessage('en', 'ログインしました。'), 'You are logged in.');
  assert.equal(translateMessage('ja', 'ログインしました。'), 'ログインしました。');
  assert.equal(
    translateMessage('en', '金額は¥100から¥1,000,000の整数で入力してください。'),
    'Please enter a whole amount between ¥100 and ¥1,000,000.',
  );
  // User-generated content passes through untouched.
  assert.equal(translateMessage('en', '猫のページ'), '猫のページ');
});

test('mistaken-tip report category and guidance render in both languages', () => {
  assert.equal(reportCategoryLabel('誤送金（金額の間違い）', 'en'), 'Mistaken tip (wrong amount)');
  assert.equal(reportCategoryLabel('誤送金（金額の間違い）', 'ja'), '誤送金（金額の間違い）');
  const ja = views.reportForm({ csrfToken: 'x', lang: 'ja' });
  assert.match(ja, /誤送金（金額の間違い）/);
  assert.match(ja, /決済手数料相当額（3\.6%）/);
  assert.match(ja, /14日間/);
  const en = views.reportForm({ csrfToken: 'x', lang: 'en' });
  assert.match(en, /Mistaken tip \(wrong amount\)/);
  assert.match(en, /payment processing fee \(3\.6%\)/);
  assert.match(en, /14 days/);
});

test('support form carries the mistaken-tip confirmation guards in both languages', () => {
  const page = {
    id: 7, name: 'テストページ', user_id: 99, color: '#0f766e', category: 'その他',
    tagline: 'tagline', activity: 'activity', bio: 'bio', links: [],
    supporter_count: 0, support_count: 0, total_received: 0,
  };
  const base = {
    page, posts: [], recentSupports: [], supportMessages: [], user: null,
    csrfToken: 'x', paymentReady: true, paymentUnavailableReason: '',
  };
  const ja = views.publicPage({ ...base, lang: 'ja' });
  assert.match(ja, /金額と送り先を確認しました/);
  assert.match(ja, /data-amount="5000"/);
  assert.match(ja, /name="amountReentry"/);
  const en = views.publicPage({ ...base, lang: 'en' });
  assert.match(en, /I checked the amount and the recipient/);
  assert.match(en, /data-amount="5000"/);
});

test('category values stay Japanese while labels translate', () => {
  assert.equal(categoryLabel('学生', 'en'), 'Students');
  assert.equal(categoryLabel('学生', 'ja'), '学生');
});

test('layout renders a language switch and English chrome', () => {
  const html = views.layout({
    title: 'Find a page', user: null, csrfToken: 'x', flash: null,
    paymentMode: 'mock', stripeKeyMode: null, content: '<p>hi</p>', lang: 'en',
  });
  assert.match(html, /<html lang="en">/);
  assert.match(html, /href="\/lang\/ja"/);
  assert.match(html, /Find a page/);
  assert.match(html, /Terms of Service/);
  const htmlJa = views.layout({
    title: 'ページを探す', user: null, csrfToken: 'x', flash: null,
    paymentMode: 'mock', stripeKeyMode: null, content: '<p>hi</p>', lang: 'ja',
  });
  assert.match(htmlJa, /<html lang="ja">/);
  assert.match(htmlJa, /href="\/lang\/en"/);
  assert.match(htmlJa, /利用規約/);
});

test('home hero is localized', () => {
  const base = { pages: [], queryText: '', category: '', dailyRanking: [], biggestSupports: [] };
  assert.match(views.home({ ...base, lang: 'en' }), /Even one fan is/);
  assert.match(views.home({ ...base, lang: 'ja' }), /ファンが1人でもいれば/);
});

test('English legal files exist, carry the precedence notice, and avoid donation wording', () => {
  for (const file of ['terms.en.md', 'privacy.en.md', 'tokushoho.en.md']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'legal', file), 'utf8');
    assert.match(text, /Japanese version is the official text and prevails/, file);
    assert.doesNotMatch(text, /donat/i, file);
  }
  const terms = fs.readFileSync(path.join(__dirname, '..', 'legal', 'terms.en.md'), 'utf8');
  assert.match(terms, /Article 10 \(Prohibited Conduct\)/);
  assert.match(terms, /illegal drugs/i);
});
