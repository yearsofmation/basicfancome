'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const port = 3223;
const base = `http://127.0.0.1:${port}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basicfancome-ranking-'));
const databasePath = path.join(tempDir, 'test.sqlite');

class Jar {
  constructor() { this.cookies = new Map(); }
  absorb(response) {
    const values = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
    for (const value of values) {
      const first = value.split(';')[0];
      const index = first.indexOf('=');
      if (index > 0) this.cookies.set(first.slice(0, index), first.slice(index + 1));
    }
  }
  header() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }
}

async function request(jar, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  const cookie = jar.header();
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, { redirect: 'manual', ...options, headers });
  jar.absorb(response);
  const text = await response.text();
  return { response, text };
}

function form(values) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
  };
}

function csrf(html) {
  const match = html.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(match, 'CSRF token was not found in the page.');
  return match[1];
}

function jstToday() {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo',
  }).formatToParts(new Date());
  const pick = (type) => (parts.find((part) => part.type === type) || {}).value || '';
  return `${pick('year')}/${pick('month')}/${pick('day')}`;
}

async function registerUser(jar, email) {
  let result = await request(jar, '/register');
  result = await request(jar, '/register', form({
    _csrf: csrf(result.text),
    displayName: 'ランキングテスト利用者',
    email,
    password: 'password123',
    agreedToTerms: 'true',
    confirmedAdult: 'true',
  }));
  assert.equal(result.response.status, 302, 'registration did not redirect');
}

async function createPage(jar, name) {
  let result = await request(jar, '/pages/new');
  result = await request(jar, '/pages', form({
    _csrf: csrf(result.text),
    name,
    tagline: 'ランキング確認用',
    activity: 'テスト活動',
    bio: 'ランキングテスト用の自己紹介です。',
    category: 'その他',
    color: '#0f766e',
  }));
  assert.equal(result.response.status, 302, 'page creation did not redirect');
  const pageId = Number(result.response.headers.get('location').split('/').pop());
  assert.ok(Number.isInteger(pageId) && pageId > 0, 'page id was not returned');
  return pageId;
}

async function completeMockSupport(guestJar, pageId, fields) {
  let result = await request(guestJar, `/pages/${pageId}`);
  assert.equal(result.response.status, 200, 'public page did not open');
  result = await request(guestJar, `/pages/${pageId}/support`, form({
    _csrf: csrf(result.text),
    confirmedAdult: 'true',
    ...fields,
  }));
  assert.equal(result.response.status, 302, 'support did not redirect to mock checkout');
  const mockLocation = result.response.headers.get('location');
  const token = new URL(mockLocation, base).searchParams.get('token');
  const supportId = Number(mockLocation.split('/').pop().split('?')[0]);
  result = await request(guestJar, mockLocation);
  assert.equal(result.response.status, 200, 'mock checkout did not open');
  result = await request(guestJar, `/mock-checkout/${supportId}/complete`, form({
    _csrf: csrf(result.text),
    token,
  }));
  assert.equal(result.response.status, 302, 'mock completion did not redirect');
  return supportId;
}

let child;
test.before(async () => {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      PAYMENT_MODE: 'mock',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become ready.');
});

test.after(() => {
  child.kill('SIGTERM');
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('home shows the empty ranking messages before any support exists', async () => {
  const result = await request(new Jar(), '/');
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('今日のランキング'), 'daily ranking heading was missing');
  assert.ok(result.text.includes('過去最高額ランキング'), 'biggest ranking heading was missing');
  assert.ok(result.text.includes('まだ今日の投げ銭はありません'), 'daily empty message was missing');
  assert.ok(result.text.includes('まだ記録がありません'), 'biggest empty message was missing');
});

test('rankings aggregate today by name, rank single biggest tips, and honor the opt-out', async () => {
  const creatorJar = new Jar();
  await registerUser(creatorJar, 'ranking-owner@example.com');
  const pageId = await createPage(creatorJar, 'ランキング対象ページ');

  const guestJar = new Jar();
  await completeMockSupport(guestJar, pageId, {
    amount: '1000', supporterName: 'タロウ', message: '応援してます！', showInRanking: 'true',
  });
  await completeMockSupport(guestJar, pageId, {
    amount: '2000', supporterName: 'タロウ', message: '', showInRanking: 'true',
  });
  // チェックを外した支援は金額が最大でもランキングに載らない。
  await completeMockSupport(guestJar, pageId, {
    amount: '5000', supporterName: 'ハナコ', message: 'すごい！',
  });
  await completeMockSupport(guestJar, pageId, {
    amount: '1500', supporterName: '', message: '匿名から応援', showInRanking: 'true',
  });
  // 匿名は別人として数える。合算されて ¥1,900 の「匿名」1件にはならない。
  await completeMockSupport(guestJar, pageId, {
    amount: '400', supporterName: '', message: '', showInRanking: 'true',
  });

  const home = await request(new Jar(), '/');
  assert.equal(home.response.status, 200);
  const dailySection = home.text.slice(
    home.text.indexOf('今日のランキング'),
    home.text.indexOf('過去最高額ランキング'),
  );
  // 今日のランキング：タロウは2件合算で ¥3,000、匿名は ¥1,500、タロウが上位。
  assert.ok(dailySection.includes('タロウ'), 'daily ranking did not include the named supporter');
  assert.ok(dailySection.includes('¥3,000'), 'daily ranking did not sum the same name');
  assert.ok(dailySection.includes('匿名'), 'daily ranking did not include the anonymous supporter');
  assert.ok(dailySection.includes('¥1,500'), 'daily ranking did not include the anonymous total');
  assert.ok(
    dailySection.indexOf('¥3,000') < dailySection.indexOf('¥1,500'),
    'daily ranking was not ordered by total amount',
  );
  assert.ok(!dailySection.includes('ハナコ'), 'opted-out supporter appeared in the daily ranking');
  assert.ok(dailySection.includes('¥400'), 'second anonymous supporter was merged into the first');
  assert.ok(!dailySection.includes('¥1,900'), 'anonymous supporters were summed as one person');

  const biggestSection = home.text.slice(home.text.indexOf('過去最高額ランキング'));
  assert.ok(biggestSection.includes('¥2,000'), 'biggest ranking did not include the largest visible tip');
  assert.ok(biggestSection.includes('ランキング対象ページ'), 'biggest ranking did not name the destination page');
  assert.ok(biggestSection.includes(`/pages/${pageId}`), 'biggest ranking did not link to the page');
  assert.ok(biggestSection.includes(jstToday()), 'biggest ranking did not show the JST date');
  assert.ok(!biggestSection.includes('¥5,000'), 'opted-out tip appeared in the biggest ranking');
  assert.ok(!home.text.includes('ハナコ'), 'opted-out supporter name appeared somewhere on the home page');
  assert.ok(!home.text.includes('まだ今日の投げ銭はありません'), 'daily empty message remained after supports');

  // ページ詳細：応援メッセージ欄に、メッセージ付き支援が金額・日付つきで並ぶ。
  // ランキング表示を外した支援のメッセージも、ページの欄には表示される。
  const page = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(page.response.status, 200);
  assert.ok(page.text.includes('<h2>応援メッセージ</h2>'), 'support message section was missing');
  assert.ok(page.text.includes('応援してます！'), 'first message was not shown');
  assert.ok(page.text.includes('すごい！'), 'message from the ranking opt-out support was not shown');
  assert.ok(page.text.includes('匿名から応援'), 'anonymous message was not shown');
  assert.ok(page.text.includes('匿名'), 'anonymous display name was not shown');
  const messageSection = page.text.slice(
    page.text.indexOf('<h2>応援メッセージ</h2>'),
    page.text.indexOf('<h2>最近の支援</h2>'),
  );
  assert.ok(messageSection.includes('¥1,000'), 'message section did not show the amount');
  assert.ok(messageSection.includes('¥5,000'), 'message section did not show the opt-out support amount');
  assert.ok(messageSection.includes(jstToday()), 'message section did not show the date');
  // 新しい順：最後に送った匿名メッセージが、最初のタロウのメッセージより前に出る。
  assert.ok(
    messageSection.indexOf('匿名から応援') < messageSection.indexOf('応援してます！'),
    'messages were not ordered newest first',
  );
});

test('supports from the other payment mode do not appear in rankings or totals', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(databasePath);
  const page = db.prepare('SELECT id FROM pages ORDER BY id ASC LIMIT 1').get();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO supports(page_id, supporter_name, supporter_key, message, show_in_ranking,
       amount, fee_amount, creator_amount, status, payment_mode, checkout_token_hash,
       confirmed_at, available_at)
     VALUES (?, '本番太郎', 'name:本番太郎', '本番メッセージ', 1, 999999, 149999, 850000,
       'confirmed', 'stripe', 'test-hash', ?, ?)`,
  ).run(page.id, now, now);
  db.close();

  const home = await request(new Jar(), '/');
  assert.ok(!home.text.includes('本番太郎'), 'stripe-mode support appeared in mock rankings');
  assert.ok(!home.text.includes('¥999,999'), 'stripe-mode amount appeared in mock rankings');
  const pageHtml = await request(new Jar(), `/pages/${page.id}`);
  assert.ok(!pageHtml.text.includes('本番メッセージ'), 'stripe-mode message appeared on the page in mock mode');
});

test('a page without any message hides the support message section', async () => {
  const creatorJar = new Jar();
  await registerUser(creatorJar, 'ranking-owner2@example.com');
  const pageId = await createPage(creatorJar, 'メッセージなしページ');

  const guestJar = new Jar();
  await completeMockSupport(guestJar, pageId, {
    amount: '500', supporterName: 'ジロウ', message: '', showInRanking: 'true',
  });

  const page = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(page.response.status, 200);
  assert.ok(!page.text.includes('<h2>応援メッセージ</h2>'), 'message section was shown without any message');
});
