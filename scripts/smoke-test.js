'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const port = 3219;
const base = `http://127.0.0.1:${port}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basicfancome-smoke-'));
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

function form(jar, values) {
  const body = new URLSearchParams(values);
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  };
}

function csrf(html) {
  const match = html.match(/name="_csrf" value="([^"]+)"/);
  if (!match) throw new Error('CSRF token was not found in the page.');
  return match[1];
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become ready.');
}

async function main() {
  const child = spawn(process.execPath, ['src/server.js'], {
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
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });

  try {
    await waitForServer();

    const creatorJar = new Jar();
    let result = await request(creatorJar, '/register');
    assert(result.response.status === 200, 'register page failed');
    result = await request(creatorJar, '/register', form(creatorJar, {
      _csrf: csrf(result.text),
      displayName: 'テスト作成者',
      email: 'creator@example.com',
      password: 'password123',
      agreedToTerms: 'true',
      confirmedAdult: 'true',
    }));
    assert(result.response.status === 302 && result.response.headers.get('location') === '/pages/new', 'registration did not redirect to page creation');

    result = await request(creatorJar, '/pages/new');
    result = await request(creatorJar, '/pages', form(creatorJar, {
      _csrf: csrf(result.text),
      name: 'テストの活動',
      tagline: '小さく試しています',
      activity: '作品づくりと記録',
      bio: 'テスト用の自己紹介です。',
      category: 'アーティスト',
      color: '#0f766e',
      link_x: 'https://x.com/example',
    }));
    assert(result.response.status === 302, 'page creation did not redirect');
    const pageLocation = result.response.headers.get('location');
    const pageId = Number(pageLocation.split('/').pop());
    assert(Number.isInteger(pageId) && pageId > 0, 'page id was not returned');

    result = await request(creatorJar, `/pages/${pageId}`);
    assert(result.text.includes('自分のページへ支援することはできません'), 'own-page notice was missing');
    result = await request(creatorJar, `/pages/${pageId}/support`, form(creatorJar, {
      _csrf: decodeURIComponent(creatorJar.cookies.get('bf_csrf')),
      amount: '1000',
      supporterName: '本人',
      message: '',
      confirmedAdult: 'true',
    }));
    assert(result.text.includes('自分のページへ支援することはできません'), 'server did not block a tip to the owner page');

    const guestJar = new Jar();
    result = await request(guestJar, `/pages/${pageId}`);
    result = await request(guestJar, `/pages/${pageId}/support`, form(guestJar, {
      _csrf: csrf(result.text),
      amount: '1000',
      supporterName: '応援する人',
      message: 'がんばってください',
      confirmedAdult: 'true',
    }));
    assert(result.response.status === 302, 'guest support did not redirect to mock checkout');
    const mockLocation = result.response.headers.get('location');
    result = await request(guestJar, mockLocation);
    assert(result.text.includes('モック決済の確認'), 'mock checkout was not shown');
    const mockCsrf = csrf(result.text);
    const token = new URL(mockLocation, base).searchParams.get('token');
    const supportId = Number(mockLocation.split('/').pop().split('?')[0]);
    result = await request(guestJar, `/mock-checkout/${supportId}/complete`, form(guestJar, {
      _csrf: mockCsrf,
      token,
    }));
    assert(result.response.status === 302, 'mock completion did not redirect');
    result = await request(guestJar, result.response.headers.get('location'));
    assert(result.text.includes('支援が記録されました'), 'support success was not shown');

    result = await request(creatorJar, '/dashboard');
    result = await request(creatorJar, '/logout', form(creatorJar, { _csrf: csrf(result.text) }));
    assert(result.response.status === 302, 'logout did not redirect');
    result = await request(creatorJar, `/pages/${pageId}`);
    assert(result.text.includes('自分のページへ支援することはできません'), 'owner browser was not recognized after logout');
    result = await request(creatorJar, `/pages/${pageId}/support`, form(creatorJar, {
      _csrf: decodeURIComponent(creatorJar.cookies.get('bf_csrf')),
      amount: '500',
      supporterName: '本人',
      message: '',
      confirmedAdult: 'true',
    }));
    assert(result.text.includes('自分のページへ支援することはできません'), 'server did not block the recognized owner after logout');

    result = await request(creatorJar, '/login');
    result = await request(creatorJar, '/login', form(creatorJar, {
      _csrf: csrf(result.text),
      email: 'creator@example.com',
      password: 'password123',
    }));
    assert(result.response.status === 302, 'creator login did not redirect');

    result = await request(creatorJar, '/dashboard');
    assert(result.text.includes('テストの活動'), 'dashboard did not include the created page');
    assert(result.text.includes('保留中'), 'dashboard did not show the 3-day hold status');
    assert(result.text.includes('¥850'), 'dashboard did not show the 85 percent share');

    result = await request(guestJar, `/report?support_id=${supportId}`);
    assert(result.text.includes('トラブル報告'), 'report form failed');
    result = await request(guestJar, '/reports', form(guestJar, {
      _csrf: csrf(result.text),
      category: '返金',
      supportId: String(supportId),
      pageId: '',
      targetInfo: `支援ID ${supportId}、テストページへの支援`,
      reporterName: '応援する人',
      contact: 'supporter@example.com',
      body: 'スモークテスト用の報告です。',
    }));
    assert(result.response.status === 302, 'report submission did not redirect');

    result = await request(guestJar, '/terms');
    assert(result.text.includes('利用規約'), 'terms page failed');
    result = await request(guestJar, '/tokushoho');
    assert(result.text.includes('特定商取引法'), 'legal disclosure page failed');

    console.log('Smoke test passed: registration, page creation, own-page block, guest mock support, dashboard hold, report submission, and legal pages.');
  } catch (error) {
    console.error(logs);
    throw error;
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
