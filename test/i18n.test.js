'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeT, normalizeLang, translateMessage, categoryLabel } = require('../src/i18n');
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
