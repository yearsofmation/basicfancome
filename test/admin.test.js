'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { adminEmails, isAdminUser, DEFAULT_ADMIN_EMAILS } = require('../src/utils');

const port = 3225;
const base = `http://127.0.0.1:${port}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basicfancome-admin-'));
const databasePath = path.join(tempDir, 'test.sqlite');
const ADMIN_EMAIL = 'admin@example.com';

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

async function registerUser(email) {
  const jar = new Jar();
  let result = await request(jar, '/register');
  result = await request(jar, '/register', form({
    _csrf: csrf(result.text),
    displayName: '管理テスト利用者',
    email,
    password: 'password123',
    agreedToTerms: 'true',
    confirmedAdult: 'true',
  }));
  assert.equal(result.response.status, 302, 'registration did not redirect');
  return jar;
}

test('admin email list: env override wins, default is the operator account', () => {
  assert.deepEqual(adminEmails(' Admin@Example.com , other@example.com '), ['admin@example.com', 'other@example.com']);
  assert.deepEqual(adminEmails(''), DEFAULT_ADMIN_EMAILS);
  assert.deepEqual(adminEmails(undefined), DEFAULT_ADMIN_EMAILS);
  assert.equal(isAdminUser({ email: 'yearsofmation@gmail.com' }, ''), true);
  assert.equal(isAdminUser({ email: 'YearsofMation@Gmail.com' }, undefined), true);
  assert.equal(isAdminUser({ email: 'yearsofmation@gmail.com' }, 'admin@example.com'), false);
  assert.equal(isAdminUser({ email: 'admin@example.com' }, 'admin@example.com'), true);
  assert.equal(isAdminUser(null), false);
  assert.equal(isAdminUser({}), false);
});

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
      ADMIN_EMAILS: ADMIN_EMAIL,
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

test('admin area is hidden from guests and non-admin users', async () => {
  const guest = new Jar();
  let result = await request(guest, '/admin');
  assert.equal(result.response.status, 404, 'guest could open /admin');
  result = await request(guest, '/admin/reports');
  assert.equal(result.response.status, 404, 'guest could open /admin/reports');
  result = await request(guest, '/admin/pages');
  assert.equal(result.response.status, 404, 'guest could open /admin/pages');

  const userJar = await registerUser('plain-user@example.com');
  result = await request(userJar, '/admin');
  assert.equal(result.response.status, 404, 'non-admin could open /admin');
  result = await request(userJar, '/dashboard');
  assert.equal(result.response.status, 200);
  assert.ok(!result.text.includes('href="/admin"'), 'non-admin saw the admin nav link');
});

test('admin can review reports and toggle their status', async () => {
  // A guest files a mistaken-tip report.
  const guest = new Jar();
  let result = await request(guest, '/report');
  result = await request(guest, '/reports', form({
    _csrf: csrf(result.text),
    category: '誤送金（金額の間違い）',
    targetInfo: 'テストページへ 2026/12/20 に ¥50,000 を送った',
    reporterName: '報告者テスト',
    contact: 'reporter@example.com',
    body: '金額を間違えて送りました。返金をお願いします。',
  }));
  assert.equal(result.response.status, 302, 'report submission did not redirect');

  const adminJar = await registerUser(ADMIN_EMAIL);
  result = await request(adminJar, '/dashboard');
  assert.ok(result.text.includes('href="/admin"'), 'admin did not see the admin nav link');

  result = await request(adminJar, '/admin');
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('未対応の報告'), 'dashboard did not show the open report label');
  assert.ok(result.text.includes('<dd>1</dd>'), 'dashboard did not count the open report');

  result = await request(adminJar, '/admin/reports');
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('誤送金（金額の間違い）'), 'report list did not show the category');
  assert.ok(result.text.includes('未対応'), 'report list did not show the open status');

  result = await request(adminJar, '/admin/reports?category=' + encodeURIComponent('返金'));
  assert.ok(!result.text.includes('金額を間違えて送りました'), 'category filter leaked another category');
  result = await request(adminJar, '/admin/reports?category=' + encodeURIComponent('誤送金（金額の間違い）'));
  assert.ok(result.text.includes('/admin/reports/1'), 'category filter hid the matching report');

  result = await request(adminJar, '/admin/reports/1');
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('金額を間違えて送りました。返金をお願いします。'), 'detail did not show the body');
  assert.ok(result.text.includes('reporter@example.com'), 'detail did not show the contact');

  // A non-admin cannot flip the status.
  const userJar = await registerUser('status-attacker@example.com');
  result = await request(userJar, '/dashboard');
  result = await request(userJar, '/admin/reports/1/status', form({ _csrf: csrf(result.text), status: 'done' }));
  assert.equal(result.response.status, 404, 'non-admin could toggle the report status');

  // Admin marks it done, and the change persists.
  result = await request(adminJar, '/admin/reports/1');
  result = await request(adminJar, '/admin/reports/1/status', form({ _csrf: csrf(result.text), status: 'done' }));
  assert.equal(result.response.status, 302, 'status toggle did not redirect');
  result = await request(adminJar, '/admin/reports/1');
  assert.ok(result.text.includes('対応済み'), 'detail did not show the done status after toggling');
  assert.ok(result.text.includes('報告の状態を更新しました'), 'no flash after toggling');

  // And back to open.
  result = await request(adminJar, '/admin/reports/1/status', form({ _csrf: csrf(result.text), status: 'open' }));
  assert.equal(result.response.status, 302);
  result = await request(adminJar, '/admin/reports/1');
  assert.ok(result.text.includes('未対応'), 'detail did not return to open');

  result = await request(adminJar, '/admin/reports/9999');
  assert.equal(result.response.status, 404, 'missing report did not 404');
});

test('admin can list pages and delete another user\'s page', async () => {
  const ownerJar = await registerUser('page-owner@example.com');
  let result = await request(ownerJar, '/pages/new');
  result = await request(ownerJar, '/pages', form({
    _csrf: csrf(result.text),
    name: '管理削除テストの活動',
    tagline: '運営が消すページ',
    activity: '管理画面の確認',
    bio: '管理削除テスト用の自己紹介です。',
    category: 'その他',
    color: '#0f766e',
  }));
  assert.equal(result.response.status, 302);
  const pageId = Number(result.response.headers.get('location').split('/').pop());

  const adminJar = await registerUser('second-admin-unused@example.com').catch(() => null);
  // ADMIN_EMAILS には admin@example.com だけが載っているので、別メールは管理者ではない。
  assert.ok(adminJar);
  result = await request(adminJar, '/admin/pages');
  assert.equal(result.response.status, 404, 'non-admin could open the admin page list');

  const realAdmin = new Jar();
  let login = await request(realAdmin, '/login');
  login = await request(realAdmin, '/login', form({
    _csrf: csrf(login.text),
    email: ADMIN_EMAIL,
    password: 'password123',
  }));
  assert.equal(login.response.status, 302, 'admin login did not redirect');

  result = await request(realAdmin, '/admin/pages');
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('管理削除テストの活動'), 'admin page list did not show the page');
  assert.ok(result.text.includes('page-owner@example.com'), 'admin page list did not show the creator');

  result = await request(realAdmin, `/admin/pages/${pageId}/delete`);
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('管理削除テストの活動'), 'admin delete confirmation did not name the page');
  result = await request(realAdmin, `/admin/pages/${pageId}/delete`, form({ _csrf: csrf(result.text) }));
  assert.equal(result.response.status, 302);
  assert.equal(result.response.headers.get('location'), '/admin/pages');

  result = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(result.response.status, 404, 'page still opens after admin deletion');
});
