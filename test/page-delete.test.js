'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const port = 3221;
const base = `http://127.0.0.1:${port}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basicfancome-delete-'));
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

async function registerUser(email) {
  const jar = new Jar();
  let result = await request(jar, '/register');
  result = await request(jar, '/register', form({
    _csrf: csrf(result.text),
    displayName: '削除テスト利用者',
    email,
    password: 'password123',
    agreedToTerms: 'true',
    confirmedAdult: 'true',
  }));
  assert.equal(result.response.status, 302, 'registration did not redirect');
  return jar;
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

test('only the owner can delete a page, and deletion removes it everywhere', async () => {
  const ownerJar = await registerUser('delete-owner@example.com');
  let result = await request(ownerJar, '/pages/new');
  result = await request(ownerJar, '/pages', form({
    _csrf: csrf(result.text),
    name: '削除テストの活動',
    tagline: '消える予定のページ',
    activity: '削除機能の確認',
    bio: '削除テスト用の自己紹介です。',
    category: 'その他',
    color: '#0f766e',
  }));
  assert.equal(result.response.status, 302, 'page creation did not redirect');
  const pageId = Number(result.response.headers.get('location').split('/').pop());
  assert.ok(Number.isInteger(pageId) && pageId > 0, 'page id was not returned');

  // The edit screen links to the delete confirmation step.
  result = await request(ownerJar, `/pages/${pageId}/edit`);
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes(`/pages/${pageId}/delete`), 'edit page did not link to the delete confirmation');

  // Another signed-in user gets 404 on both the confirmation and the action.
  const otherJar = await registerUser('delete-other@example.com');
  result = await request(otherJar, `/pages/${pageId}/delete`);
  assert.equal(result.response.status, 404, 'non-owner could open the delete confirmation');
  result = await request(otherJar, '/dashboard');
  result = await request(otherJar, `/pages/${pageId}/delete`, form({ _csrf: csrf(result.text) }));
  assert.equal(result.response.status, 404, 'non-owner could delete the page');
  result = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(result.response.status, 200, 'page disappeared after a non-owner delete attempt');

  // An unauthenticated request is sent to login and deletes nothing.
  const guestJar = new Jar();
  result = await request(guestJar, `/pages/${pageId}`);
  result = await request(guestJar, `/pages/${pageId}/delete`, form({ _csrf: csrf(result.text) }));
  assert.equal(result.response.status, 302);
  assert.equal(result.response.headers.get('location'), '/login', 'unauthenticated delete was not sent to login');
  result = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(result.response.status, 200, 'page disappeared after an unauthenticated delete attempt');

  // The owner sees a confirmation step, then deletes.
  result = await request(ownerJar, `/pages/${pageId}/delete`);
  assert.equal(result.response.status, 200);
  assert.ok(result.text.includes('削除テストの活動'), 'confirmation did not name the page');
  result = await request(ownerJar, `/pages/${pageId}/delete`, form({ _csrf: csrf(result.text) }));
  assert.equal(result.response.status, 302, 'delete did not redirect');
  assert.equal(result.response.headers.get('location'), '/dashboard', 'delete did not redirect to the dashboard');

  result = await request(ownerJar, '/dashboard');
  assert.ok(result.text.includes('ページを削除しました'), 'dashboard did not show the deletion flash');
  assert.ok(!result.text.includes('削除テストの活動'), 'deleted page is still listed on the dashboard');

  result = await request(new Jar(), `/pages/${pageId}`);
  assert.equal(result.response.status, 404, 'public page still opens after deletion');
});
