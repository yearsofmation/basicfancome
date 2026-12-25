'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Local development convenience: load app/.env when present. Hosting
// providers inject the same variables directly, and no secret is read from
// any other file.
try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {}

const express = require('express');
const { marked } = require('marked');
const { query, get, run, transaction } = require('./db');
const stripeService = require('./stripe-service');
const views = require('./views');
const { normalizeLang, LANG_COOKIE, translateMessage } = require('./i18n');
const {
  CATEGORIES,
  REPORT_CATEGORIES,
  MIN_AMOUNT,
  MAX_AMOUNT,
  cleanText,
  validateAmount,
  validateSupportConfirmation,
  splitFee,
  formatYen,
  addDays,
  holdDaysFor,
  randomToken,
  hashToken,
  hashIdentifier,
  hashPassword,
  verifyPassword,
  parseLinks,
  parseStoredLinks,
  isAdminUser,
} = require('./utils');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const SESSION_COOKIE = 'bf_session';
const OWNER_COOKIE = 'bf_owner';
const CSRF_COOKIE = 'bf_csrf';
const FLASH_COOKIE = 'bf_flash';
const SESSION_DAYS = 30;

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');

// Stripe requires the exact request bytes for webhook signature verification.
// Keep this route before JSON/urlencoded body parsers.
app.post('/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  if (stripeService.paymentMode !== 'stripe') return res.status(404).json({ error: 'Stripe webhook is disabled in mock mode.' });
  let event;
  try {
    event = stripeService.constructWebhookEvent(req.body, req.get('stripe-signature'));
  } catch (error) {
    console.error('Stripe webhook signature verification failed:', error.message);
    return res.status(400).send('Webhook Error');
  }

  try {
    const duplicate = get('SELECT event_id FROM webhook_events WHERE event_id = ?', event.id);
    if (duplicate) return res.json({ received: true, duplicate: true });
    handleStripeEvent(event);
    run('INSERT INTO webhook_events(event_id, event_type) VALUES (?, ?)', event.id, event.type);
    return res.json({ received: true });
  } catch (error) {
    console.error(`Stripe webhook processing failed (${event.type}):`, error);
    return res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use('/public', express.static(path.join(__dirname, '..', 'public'), { maxAge: '7d', immutable: false }));
app.get('/styles.css', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'styles.css')));
app.get('/app.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'app.js')));
app.get('/icon.svg', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'icon.svg')));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

function parseCookies(req) {
  const cookies = {};
  const header = req.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(value); } catch { cookies[key] = value; }
  }
  return cookies;
}

function cookieOptions(maxAgeMs, httpOnly = true) {
  return {
    httpOnly,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: maxAgeMs,
  };
}

app.use((req, res, next) => {
  req.cookies = parseCookies(req);
  if (!req.cookies[CSRF_COOKIE]) {
    const token = randomToken(24);
    req.cookies[CSRF_COOKIE] = token;
    res.cookie(CSRF_COOKIE, token, cookieOptions(1000 * 60 * 60 * 24 * 30));
  }
  req.csrfToken = req.cookies[CSRF_COOKIE];
  req.lang = normalizeLang(req.cookies[LANG_COOKIE]);

  const sessionToken = req.cookies[SESSION_COOKIE];
  req.user = null;
  if (sessionToken) {
    const session = get(
      `SELECT users.* FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      hashToken(sessionToken),
      new Date().toISOString(),
    );
    if (session) req.user = session;
  }

  // A creator is also recognized on this browser after logout through an
  // opaque, rotating owner token. This lets the server keep blocking a tip
  // to that creator's own page without asking guests to register.
  req.recognizedOwnerId = req.user?.id || null;
  if (!req.recognizedOwnerId && req.cookies[OWNER_COOKIE]) {
    const owner = get('SELECT id FROM users WHERE owner_token_hash = ?', hashToken(req.cookies[OWNER_COOKIE]));
    if (owner) req.recognizedOwnerId = owner.id;
  }

  // 運営管理画面（/admin）の可否は、ログイン中ユーザーのメールアドレスが
  // 管理者リスト（環境変数 ADMIN_EMAILS、未設定時はデフォルト）に含まれるかで決まる。
  req.isAdmin = isAdminUser(req.user);

  const flashRaw = req.cookies[FLASH_COOKIE];
  req.flash = null;
  if (flashRaw) {
    try {
      req.flash = JSON.parse(Buffer.from(flashRaw, 'base64url').toString('utf8'));
    } catch { req.flash = null; }
    res.clearCookie(FLASH_COOKIE, { path: '/' });
  }
  next();
});

function setFlash(res, message, type = 'info') {
  const encoded = Buffer.from(JSON.stringify({ message, type }), 'utf8').toString('base64url');
  res.cookie(FLASH_COOKIE, encoded, cookieOptions(1000 * 60, false));
}

function tr(req, text) {
  return translateMessage(req.lang, text);
}

function verifyCsrf(req) {
  const expected = req.cookies[CSRF_COOKIE];
  const actual = req.body?._csrf;
  if (!expected || !actual) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(actual));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireCsrf(req, res, next) {
  if (!verifyCsrf(req)) {
    const error = new Error('セッションの有効期限が切れました。もう一度お試しください。');
    error.status = 403;
    return next(error);
  }
  return next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    setFlash(res, 'ログインしてください。', 'error');
    return res.redirect('/login');
  }
  return next();
}

// 管理者以外には管理画面の存在自体を漏らさないため、未ログイン・非管理者とも
// 通常の404と同じ応答を返す。
function requireAdmin(req, res, next) {
  if (!req.user || !req.isAdmin) {
    return render(req, res, 'ページが見つかりません', views.simplePage({
      heading: tr(req, 'ページが見つかりませんでした'),
      body: tr(req, 'URLを確認して、もう一度お試しください。'),
      lang: req.lang,
    }), 404);
  }
  return next();
}

const rateBuckets = new Map();
function rateLimit(key, limit, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    const bucketKey = `${key}:${req.ip}`;
    const bucket = (rateBuckets.get(bucketKey) || []).filter((time) => now - time < windowMs);
    if (bucket.length >= limit) {
      const error = new Error('短時間に操作が集中しました。少し待ってからお試しください。');
      error.status = 429;
      return next(error);
    }
    bucket.push(now);
    rateBuckets.set(bucketKey, bucket);
    return next();
  };
}

function render(req, res, title, content, status = 200) {
  const flash = req.flash
    ? { ...req.flash, message: tr(req, req.flash.message) }
    : req.flash;
  res.status(status).type('html').send(views.layout({
    title: tr(req, title),
    user: req.user,
    isAdmin: req.isAdmin,
    csrfToken: req.csrfToken,
    flash,
    paymentMode: stripeService.paymentMode,
    stripeKeyMode: stripeService.stripeKeyMode,
    content,
    lang: req.lang,
  }));
}

// 表示・集計は現在の決済モードの支援だけを数える。モック決済で作られた
// テスト支援が、本番（Stripe）に切り替えた後も支援総額やランキングに
// 残らないようにするため。paymentMode は 'mock' か 'stripe' のどちらか。
const currentPaymentMode = stripeService.paymentMode;

function pageStatsSql(alias = 'p') {
  return `SELECT ${alias}.*, COALESCE(s.supporter_count, 0) AS supporter_count,
      COALESCE(s.support_count, 0) AS support_count,
      COALESCE(s.total_received, 0) AS total_received
    FROM pages ${alias}
    LEFT JOIN (
      SELECT page_id, COUNT(*) AS support_count, COUNT(DISTINCT supporter_key) AS supporter_count,
             SUM(amount) AS total_received
      FROM supports WHERE status = 'confirmed' AND payment_mode = '${currentPaymentMode}' GROUP BY page_id
    ) s ON s.page_id = ${alias}.id`;
}

function hydratePage(row) {
  if (!row) return null;
  return { ...row, links: parseStoredLinks(row.links_json) };
}

function getPageWithStats(id) {
  return hydratePage(get(`${pageStatsSql()} WHERE p.id = ?`, Number(id)));
}

function listPages({ q = '', category = '' } = {}) {
  const conditions = [];
  const params = [];
  if (category) {
    conditions.push('p.category = ?');
    params.push(category);
  }
  if (q) {
    conditions.push('(p.name LIKE ? OR p.tagline LIKE ? OR p.activity LIKE ? OR p.bio LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return query(`${pageStatsSql()} ${where} ORDER BY total_received DESC, p.id ASC`, ...params).map(hydratePage);
}

// 「今日」は日本時間（JST）の暦日で区切る。confirmed_at は UTC の ISO 文字列で
// 保存されているため、JST の当日 00:00〜翌日 00:00 を UTC に直して範囲比較する。
function jstTodayRange(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const pick = (type) => (parts.find((part) => part.type === type) || {}).value || '';
  const start = new Date(`${pick('year')}-${pick('month')}-${pick('day')}T00:00:00+09:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

// 今日のランキング：確定済み・表示可の支援を、表示名（ニックネーム、なければ匿名）
// ごとに合計し、金額の大きい順に上位10件。同名は同一人物として合算し、
// 匿名は1件ごとに別人物として数える（supporter_key で分ける）。
function dailyRanking() {
  const { start, end } = jstTodayRange();
  return query(
    `SELECT COALESCE(MAX(supporter_name), '匿名') AS display_name,
            SUM(amount) AS total_amount,
            COUNT(*) AS support_count
     FROM supports
     WHERE status = 'confirmed' AND payment_mode = '${currentPaymentMode}'
       AND show_in_ranking = 1 AND confirmed_at >= ? AND confirmed_at < ?
     GROUP BY supporter_key
     ORDER BY total_amount DESC, MIN(id) ASC
     LIMIT 10`,
    start,
    end,
  );
}

// 過去最高額ランキング：全期間で1回の支援額が大きい順に上位10件。
function biggestSupports() {
  return query(
    `SELECT supports.supporter_name, supports.amount, supports.confirmed_at,
            pages.id AS page_id, pages.name AS page_name
     FROM supports
     JOIN pages ON pages.id = supports.page_id
     WHERE supports.status = 'confirmed' AND supports.payment_mode = '${currentPaymentMode}' AND supports.show_in_ranking = 1
     ORDER BY supports.amount DESC, supports.id ASC
     LIMIT 10`,
  );
}

function createSession(res, userId) {
  const token = randomToken(32);
  const expires = addDays(new Date(), SESSION_DAYS);
  run('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)', hashToken(token), userId, expires.toISOString());
  res.cookie(SESSION_COOKIE, token, cookieOptions(SESSION_DAYS * 24 * 60 * 60 * 1000));
}

function rotateOwnerToken(res, userId) {
  const token = randomToken(32);
  run('UPDATE users SET owner_token_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', hashToken(token), userId);
  res.cookie(OWNER_COOKIE, token, cookieOptions(365 * 24 * 60 * 60 * 1000));
  return token;
}

function validatePageInput(body) {
  const name = cleanText(body.name, 40);
  const tagline = cleanText(body.tagline, 60);
  const activity = cleanText(body.activity, 80);
  const bio = cleanText(body.bio, 600);
  const category = cleanText(body.category, 40);
  const color = cleanText(body.color, 16) || '#0f766e';
  if (!name || !tagline || !activity || !bio) throw new Error('ページ名、ひとこと、活動・目標、自己紹介を入力してください。');
  if (!CATEGORIES.includes(category)) throw new Error('カテゴリが正しくありません。');
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error('テーマカラーが正しくありません。');
  return { name, tagline, activity, bio, category, color, links: parseLinks(body) };
}

function confirmSupport(supportId, details = {}) {
  const support = get('SELECT * FROM supports WHERE id = ?', Number(supportId));
  if (!support) throw new Error(`Support ${supportId} was not found while confirming payment.`);
  const confirmedAt = support.confirmed_at || new Date().toISOString();
  const availableAt = support.available_at || addDays(confirmedAt, holdDaysFor(support.amount)).toISOString();
  const supporterKey = details.supporterEmail
    ? `email:${hashIdentifier(details.supporterEmail)}`
    : support.supporter_key;
  run(
    `UPDATE supports SET
       status = 'confirmed',
       supporter_key = ?,
       stripe_checkout_session_id = COALESCE(?, stripe_checkout_session_id),
       stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
       stripe_charge_id = COALESCE(?, stripe_charge_id),
       confirmed_at = ?,
       available_at = ?,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    supporterKey,
    details.checkoutSessionId || null,
    details.paymentIntentId || null,
    details.chargeId || null,
    confirmedAt,
    availableAt,
    support.id,
  );
  return get('SELECT * FROM supports WHERE id = ?', support.id);
}

function markSupport(supportId, status, details = {}) {
  if (!supportId) return;
  run(
    `UPDATE supports SET status = ?,
       stripe_checkout_session_id = COALESCE(?, stripe_checkout_session_id),
       stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
       stripe_charge_id = COALESCE(?, stripe_charge_id),
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status NOT IN ('confirmed','refunded')`,
    status,
    details.checkoutSessionId || null,
    details.paymentIntentId || null,
    details.chargeId || null,
    Number(supportId),
  );
}

function supportIdFromMetadata(object) {
  const raw = object?.metadata?.basicfancome_support_id;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function findSupportForStripeObject(object) {
  const metadataId = supportIdFromMetadata(object);
  if (metadataId) return get('SELECT * FROM supports WHERE id = ?', metadataId);
  if (object?.id?.startsWith('cs_')) return get('SELECT * FROM supports WHERE stripe_checkout_session_id = ?', object.id);
  if (object?.id?.startsWith('pi_')) return get('SELECT * FROM supports WHERE stripe_payment_intent_id = ?', object.id);
  if (object?.payment_intent) return get('SELECT * FROM supports WHERE stripe_payment_intent_id = ?', object.payment_intent);
  if (object?.id?.startsWith('ch_')) return get('SELECT * FROM supports WHERE stripe_charge_id = ?', object.id);
  return null;
}

function handleStripeEvent(event) {
  const object = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      if (object.payment_status === 'paid' || event.type.endsWith('async_payment_succeeded')) {
        const support = findSupportForStripeObject(object);
        if (support) {
          confirmSupport(support.id, {
            checkoutSessionId: object.id,
            paymentIntentId: typeof object.payment_intent === 'string' ? object.payment_intent : null,
            supporterEmail: object.customer_details?.email || object.customer_email || null,
          });
        }
      }
      break;
    }
    case 'checkout.session.expired': {
      const support = findSupportForStripeObject(object);
      if (support) markSupport(support.id, 'cancelled', { checkoutSessionId: object.id });
      break;
    }
    case 'payment_intent.succeeded': {
      const support = findSupportForStripeObject(object);
      if (support) {
        confirmSupport(support.id, {
          paymentIntentId: object.id,
          chargeId: typeof object.latest_charge === 'string' ? object.latest_charge : null,
        });
      }
      break;
    }
    case 'payment_intent.payment_failed': {
      const support = findSupportForStripeObject(object);
      if (support) markSupport(support.id, 'failed', { paymentIntentId: object.id });
      break;
    }
    case 'charge.refunded': {
      const support = findSupportForStripeObject(object);
      if (support) {
        run(
          `UPDATE supports SET status = 'refunded', stripe_charge_id = COALESCE(?, stripe_charge_id), updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          object.id,
          support.id,
        );
      }
      break;
    }
    case 'charge.dispute.created': {
      const support =
        (object.charge ? get('SELECT * FROM supports WHERE stripe_charge_id = ?', object.charge) : null) ||
        (object.payment_intent
          ? get('SELECT * FROM supports WHERE stripe_payment_intent_id = ?', object.payment_intent)
          : null);
      run(
        `INSERT INTO disputes (stripe_dispute_id, support_id, stripe_charge_id, amount, status, reason)
         VALUES (?, ?, ?, ?, 'open', ?)
         ON CONFLICT(stripe_dispute_id) DO NOTHING`,
        object.id,
        support ? support.id : null,
        object.charge || null,
        object.amount || null,
        object.reason || null,
      );
      break;
    }
    case 'charge.dispute.closed': {
      const finalStatus = object.status === 'won' ? 'won' : 'lost';
      run(
        `UPDATE disputes SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE stripe_dispute_id = ?`,
        finalStatus,
        object.id,
      );
      if (finalStatus === 'lost') {
        const dispute = get('SELECT support_id FROM disputes WHERE stripe_dispute_id = ?', object.id);
        if (dispute && dispute.support_id) {
          run(
            `UPDATE supports SET status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'confirmed'`,
            dispute.support_id,
          );
        }
      }
      break;
    }
    case 'account.updated': {
      stripeService.syncAccount(object);
      break;
    }
    default:
      break;
  }
}

app.get('/lang/:lang', (req, res) => {
  const lang = normalizeLang(req.params.lang);
  res.cookie(LANG_COOKIE, lang, cookieOptions(365 * 24 * 60 * 60 * 1000, false));
  return res.redirect(req.get('referer') || '/');
});

app.get('/healthz', (req, res) => res.json({
  ok: true,
  paymentMode: stripeService.paymentMode,
  stripeKeyMode: stripeService.stripeKeyMode,
  secretKeyConfigured: stripeService.secretKeyConfigured,
  envKeyReport: stripeService.envKeyReport,
  publishableKeyConfigured: stripeService.publishableKeyConfigured,
  webhookConfigured: stripeService.webhookConfigured,
}));

app.get('/', (req, res) => {
  const q = cleanText(req.query.q, 80);
  const category = CATEGORIES.includes(req.query.category) ? req.query.category : '';
  render(req, res, 'ページを探す', views.home({
    lang: req.lang,
    pages: listPages({ q, category }),
    queryText: q,
    category,
    dailyRanking: dailyRanking(),
    biggestSupports: biggestSupports(),
  }));
});

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  return render(req, res, 'ページ作成者として登録', views.authPage({ kind: 'register', csrfToken: req.csrfToken, lang: req.lang }));
});

app.post('/register', requireCsrf, rateLimit('register', 10, 60 * 60 * 1000), (req, res, next) => {
  try {
    const displayName = cleanText(req.body.displayName, 40);
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = String(req.body.password || '');
    if (!displayName) throw new Error('表示名を入力してください。');
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('メールアドレスの形式が正しくありません。');
    if (password.length < 8 || password.length > 128) throw new Error('パスワードは8文字以上128文字以内で入力してください。');
    if (req.body.agreedToTerms !== 'true') throw new Error('利用規約への同意が必要です。');
    if (req.body.confirmedAdult !== 'true') throw new Error('18歳以上であることの確認が必要です。18歳未満の方は利用できません。');
    const now = new Date().toISOString();
    const result = run(
      'INSERT INTO users(email, password_hash, display_name, agreed_terms_at, adult_confirmed_at) VALUES (?, ?, ?, ?, ?)',
      email,
      hashPassword(password),
      displayName,
      now,
      now,
    );
    const userId = Number(result.lastInsertRowid);
    rotateOwnerToken(res, userId);
    createSession(res, userId);
    setFlash(res, '登録しました。次にページを作ってください。');
    return res.redirect('/pages/new');
  } catch (error) {
    if (String(error.message).includes('UNIQUE constraint failed: users.email')) {
      error.message = 'このメールアドレスはすでに登録されています。';
    }
    return next(error);
  }
});

app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  return render(req, res, 'ログイン', views.authPage({ kind: 'login', csrfToken: req.csrfToken, lang: req.lang }));
});

app.post('/login', requireCsrf, rateLimit('login', 12, 15 * 60 * 1000), (req, res, next) => {
  const email = cleanText(req.body.email, 254).toLowerCase();
  const user = get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !verifyPassword(req.body.password || '', user.password_hash)) {
    const error = new Error('メールアドレスまたはパスワードが正しくありません。');
    error.status = 401;
    return next(error);
  }
  rotateOwnerToken(res, user.id);
  createSession(res, user.id);
  setFlash(res, 'ログインしました。');
  return res.redirect('/dashboard');
});

app.post('/logout', requireCsrf, requireAuth, (req, res) => {
  const token = req.cookies[SESSION_COOKIE];
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  setFlash(res, 'ログアウトしました。');
  return res.redirect('/');
});

app.get('/pages/new', requireAuth, (req, res) => {
  render(req, res, 'ページを作る', views.pageForm({ csrfToken: req.csrfToken, lang: req.lang }));
});

app.post('/pages', requireCsrf, requireAuth, (req, res, next) => {
  try {
    const input = validatePageInput(req.body);
    const result = run(
      `INSERT INTO pages(user_id, name, tagline, activity, bio, category, color, links_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      req.user.id,
      input.name,
      input.tagline,
      input.activity,
      input.bio,
      input.category,
      input.color,
      JSON.stringify(input.links),
    );
    setFlash(res, 'ページを作成しました。');
    return res.redirect(`/pages/${Number(result.lastInsertRowid)}`);
  } catch (error) {
    return next(error);
  }
});

app.get('/pages/:id', (req, res, next) => {
  const page = getPageWithStats(req.params.id);
  if (!page) {
    const error = new Error('ページが見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  const posts = query('SELECT * FROM posts WHERE page_id = ? ORDER BY id DESC LIMIT 50', page.id);
  const recentSupports = query(
    `SELECT supporter_name, message, confirmed_at, created_at FROM supports
     WHERE page_id = ? AND status = 'confirmed' AND payment_mode = '${currentPaymentMode}' ORDER BY id DESC LIMIT 20`,
    page.id,
  );
  const supportMessages = query(
    `SELECT supporter_name, message, amount, confirmed_at, created_at FROM supports
     WHERE page_id = ? AND status = 'confirmed' AND payment_mode = '${currentPaymentMode}' AND message IS NOT NULL AND TRIM(message) <> ''
     ORDER BY id DESC LIMIT 20`,
    page.id,
  );
  const creator = get('SELECT * FROM users WHERE id = ?', page.user_id);
  const paymentReady = stripeService.paymentMode === 'mock' || Boolean(creator?.stripe_account_id && creator?.stripe_charges_enabled);
  const reason = stripeService.paymentMode === 'stripe' && !paymentReady ? 'このページはStripeの受け取り設定が完了するまで支援を受けられません。' : '';
  return render(req, res, page.name, views.publicPage({
    lang: req.lang,
    page,
    posts,
    recentSupports,
    supportMessages,
    user: req.user,
    isOwner: Number(req.recognizedOwnerId) === Number(page.user_id),
    csrfToken: req.csrfToken,
    paymentReady,
    paymentUnavailableReason: reason ? tr(req, reason) : reason,
  }));
});

app.get('/pages/:id/edit', requireAuth, (req, res, next) => {
  const page = getPageWithStats(req.params.id);
  if (!page || Number(page.user_id) !== Number(req.user.id)) {
    const error = new Error('編集できるページが見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  return render(req, res, 'ページを編集', views.pageForm({ csrfToken: req.csrfToken, page, lang: req.lang }));
});

app.post('/pages/:id/edit', requireCsrf, requireAuth, (req, res, next) => {
  try {
    const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
    if (!page || Number(page.user_id) !== Number(req.user.id)) throw new Error('編集できるページが見つかりませんでした。');
    const input = validatePageInput(req.body);
    run(
      `UPDATE pages SET name = ?, tagline = ?, activity = ?, bio = ?, category = ?, color = ?, links_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      input.name, input.tagline, input.activity, input.bio, input.category, input.color, JSON.stringify(input.links), page.id,
    );
    setFlash(res, 'ページを保存しました。');
    return res.redirect(`/pages/${page.id}`);
  } catch (error) {
    return next(error);
  }
});

app.get('/pages/:id/delete', requireAuth, (req, res, next) => {
  const page = getPageWithStats(req.params.id);
  if (!page || Number(page.user_id) !== Number(req.user.id)) {
    const error = new Error('削除できるページが見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  return render(req, res, 'ページを削除', views.pageDeleteConfirm({ csrfToken: req.csrfToken, page, lang: req.lang }));
});

app.post('/pages/:id/delete', requireCsrf, requireAuth, (req, res, next) => {
  try {
    const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
    if (!page || Number(page.user_id) !== Number(req.user.id)) {
      const error = new Error('削除できるページが見つかりませんでした。');
      error.status = 404;
      throw error;
    }
    // posts/supports は pages への外部キー ON DELETE CASCADE で一緒に消え、
    // reports.page_id は ON DELETE SET NULL で報告本文だけが残る（db.js のスキーマ定義どおり）。
    run('DELETE FROM pages WHERE id = ? AND user_id = ?', page.id, req.user.id);
    setFlash(res, 'ページを削除しました。');
    return res.redirect('/dashboard');
  } catch (error) {
    return next(error);
  }
});

app.post('/pages/:id/posts', requireCsrf, requireAuth, (req, res, next) => {
  try {
    const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
    if (!page || Number(page.user_id) !== Number(req.user.id)) throw new Error('自分のページにだけ投稿できます。');
    const body = cleanText(req.body.body, 280);
    if (!body) throw new Error('近況を入力してください。');
    run('INSERT INTO posts(page_id, body) VALUES (?, ?)', page.id, body);
    setFlash(res, '近況を投稿しました。');
    return res.redirect('/dashboard');
  } catch (error) {
    return next(error);
  }
});

app.post('/pages/:id/support', requireCsrf, rateLimit('support', 30, 60 * 60 * 1000), async (req, res, next) => {
  try {
    const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
    if (!page) throw new Error('ページが見つかりませんでした。');
    if (req.recognizedOwnerId && Number(req.recognizedOwnerId) === Number(page.user_id)) {
      throw new Error('自分のページへ支援することはできません。');
    }
    if (req.body.confirmedAdult !== 'true') {
      throw new Error('18歳以上であることの確認が必要です。18歳未満の方は利用できません。');
    }
    const amount = validateAmount(req.body.amount);
    // 誤送金予防：10,000円以上は確認チェック必須、100,000円以上は金額の再入力一致が必須。
    validateSupportConfirmation(amount, {
      amountConfirmed: req.body.amountConfirmed === 'true',
      reenteredAmount: req.body.amountReentry,
    });
    const { feeAmount, creatorAmount } = splitFee(amount);
    let creator = get('SELECT * FROM users WHERE id = ?', page.user_id);
    if (!creator) throw new Error('ページの作成者が見つかりませんでした。');

    if (stripeService.paymentMode === 'stripe') {
      creator = await stripeService.refreshConnectAccount(creator).catch(() => creator);
      if (!creator.stripe_account_id || !creator.stripe_charges_enabled) {
        throw new Error('このページはStripeの受け取り設定が完了するまで支援を受けられません。');
      }
      if (!stripeService.webhookConfigured) {
        throw new Error('決済完了通知の設定が未完了のため、現在Stripe決済を開始できません。');
      }
    }

    const supporterName = cleanText(req.body.supporterName, 30) || null;
    const message = cleanText(req.body.message, 200) || null;
    // ランキング表示はデフォルト可。チェックを外した支援はランキングに載せない。
    // 名前・メッセージ・表示可否はこの時点で supports に保存され、Stripe 経由でも
    // webhook の確定処理がこれらの列を上書きしないため、そのまま残る。
    const showInRanking = req.body.showInRanking === 'true' ? 1 : 0;
    const supporterKey = supporterName ? `name:${supporterName.toLowerCase()}` : `anon:${crypto.randomUUID()}`;
    const checkoutToken = randomToken(32);
    const result = run(
      `INSERT INTO supports(page_id, supporter_name, supporter_key, message, show_in_ranking, amount, fee_amount, creator_amount, status, payment_mode, checkout_token_hash, stripe_account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      page.id,
      supporterName,
      supporterKey,
      message,
      showInRanking,
      amount,
      feeAmount,
      creatorAmount,
      stripeService.paymentMode,
      hashToken(checkoutToken),
      creator.stripe_account_id || null,
    );
    const support = get('SELECT * FROM supports WHERE id = ?', Number(result.lastInsertRowid));

    if (stripeService.paymentMode === 'mock') {
      return res.redirect(`/mock-checkout/${support.id}?token=${encodeURIComponent(checkoutToken)}`);
    }

    try {
      const session = await stripeService.createTipCheckout({ req, support, page, creatorUser: creator, checkoutToken });
      return res.redirect(303, session.url);
    } catch (error) {
      markSupport(support.id, 'failed');
      throw error;
    }
  } catch (error) {
    return next(error);
  }
});

function supportFromToken(req) {
  const support = get('SELECT * FROM supports WHERE id = ?', Number(req.params.id));
  const token = req.query.token || req.body?.token || '';
  if (!support || !token || hashToken(token) !== support.checkout_token_hash) return null;
  return support;
}

app.get('/mock-checkout/:id', (req, res, next) => {
  if (stripeService.paymentMode !== 'mock') {
    const error = new Error('モック決済は無効です。');
    error.status = 404;
    return next(error);
  }
  const support = supportFromToken(req);
  if (!support || support.status !== 'pending') {
    const error = new Error('確認できるモック決済が見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  const page = get('SELECT * FROM pages WHERE id = ?', support.page_id);
  return render(req, res, 'モック決済', views.mockCheckout({ support, page, token: req.query.token, csrfToken: req.csrfToken, lang: req.lang }));
});

app.post('/mock-checkout/:id/complete', requireCsrf, (req, res, next) => {
  try {
    if (stripeService.paymentMode !== 'mock') throw new Error('モック決済は無効です。');
    const support = supportFromToken(req);
    if (!support || support.status !== 'pending') throw new Error('完了できるモック決済が見つかりませんでした。');
    confirmSupport(support.id);
    return res.redirect(`/support/success?support_id=${support.id}&token=${encodeURIComponent(req.body.token)}`);
  } catch (error) {
    return next(error);
  }
});

app.post('/mock-checkout/:id/cancel', requireCsrf, (req, res, next) => {
  try {
    if (stripeService.paymentMode !== 'mock') throw new Error('モック決済は無効です。');
    const support = supportFromToken(req);
    if (!support || support.status !== 'pending') throw new Error('キャンセルできるモック決済が見つかりませんでした。');
    markSupport(support.id, 'cancelled');
    return res.redirect(`/support/cancel?support_id=${support.id}&token=${encodeURIComponent(req.body.token)}`);
  } catch (error) {
    return next(error);
  }
});

app.get('/support/success', (req, res, next) => {
  req.params.id = req.query.support_id;
  const support = supportFromToken(req);
  if (!support) {
    const error = new Error('支援が見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  const page = get('SELECT * FROM pages WHERE id = ?', support.page_id);
  return render(req, res, '支援の状態', views.supportStatus({ support, page, lang: req.lang }));
});

app.get('/support/cancel', (req, res, next) => {
  req.params.id = req.query.support_id;
  const support = supportFromToken(req);
  if (!support) {
    const error = new Error('支援が見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  const page = get('SELECT * FROM pages WHERE id = ?', support.page_id);
  if (support.payment_mode === 'stripe' && support.status === 'pending') {
    return render(req, res, '決済画面を離れました', views.simplePage({
      heading: tr(req, '決済画面を離れました'),
      body: tr(req, '決済が完了していない場合、支援は確定しません。完了通知が届いた場合は、支援ページに記録されます。'),
      href: `/pages/${page.id}`,
      linkText: tr(req, 'ページへ戻る'),
      lang: req.lang,
    }));
  }
  return render(req, res, '支援の状態', views.supportStatus({ support, page, lang: req.lang }));
});

app.get('/dashboard', requireAuth, async (req, res, next) => {
  try {
    let user = req.user;
    if (stripeService.paymentMode === 'stripe' && user.stripe_account_id) {
      user = await stripeService.refreshConnectAccount(user).catch(() => user);
      req.user = user;
    }
    const pages = query(`${pageStatsSql()} WHERE p.user_id = ? ORDER BY p.id ASC`, user.id).map(hydratePage);
    const supports = query(
      `SELECT supports.*, pages.name AS page_name FROM supports
       JOIN pages ON pages.id = supports.page_id
       WHERE pages.user_id = ? AND supports.payment_mode = '${currentPaymentMode}' ORDER BY supports.id DESC LIMIT 200`,
      user.id,
    );
    const now = new Date().toISOString();
    const totals = get(
      `SELECT
         COALESCE(SUM(CASE WHEN supports.status = 'confirmed' THEN supports.amount ELSE 0 END), 0) AS total_received,
         COALESCE(SUM(CASE WHEN supports.status = 'confirmed' THEN supports.creator_amount ELSE 0 END), 0) AS total_creator_amount,
         COALESCE(SUM(CASE WHEN supports.status = 'confirmed' AND supports.available_at > ? THEN supports.creator_amount ELSE 0 END), 0) AS holding_amount,
         COALESCE(SUM(CASE WHEN supports.status = 'confirmed' AND supports.available_at <= ? THEN supports.creator_amount ELSE 0 END), 0) AS available_amount
       FROM supports JOIN pages ON pages.id = supports.page_id WHERE pages.user_id = ? AND supports.payment_mode = '${currentPaymentMode}'`,
      now,
      now,
      user.id,
    );
    return render(req, res, 'マイページ', views.dashboard({ user, pages, supports, totals, csrfToken: req.csrfToken, lang: req.lang }));
  } catch (error) {
    return next(error);
  }
});

app.post('/connect/onboard', requireCsrf, requireAuth, async (req, res, next) => {
  try {
    if (stripeService.paymentMode === 'mock') {
      run(
        `UPDATE users SET stripe_account_id = COALESCE(stripe_account_id, ?), stripe_charges_enabled = 1, stripe_payouts_enabled = 1, stripe_details_submitted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        `mock_acct_${req.user.id}`,
        req.user.id,
      );
      setFlash(res, 'モックモードの受け取り設定を完了しました。');
      return res.redirect('/dashboard');
    }
    const link = await stripeService.createOnboardingLink(req.user, req);
    return res.redirect(303, link.url);
  } catch (error) {
    return next(error);
  }
});

app.get('/connect/return', requireAuth, async (req, res) => {
  if (stripeService.paymentMode === 'stripe') {
    req.user = await stripeService.refreshConnectAccount(req.user).catch(() => req.user);
  }
  setFlash(res, 'Stripeから戻りました。受け取り設定の状態を確認してください。');
  return res.redirect('/dashboard');
});

app.get('/connect/refresh', requireAuth, async (req, res, next) => {
  try {
    if (stripeService.paymentMode === 'mock') return res.redirect('/dashboard');
    const link = await stripeService.createOnboardingLink(req.user, req);
    return res.redirect(303, link.url);
  } catch (error) {
    return next(error);
  }
});

app.post('/connect/dashboard', requireCsrf, requireAuth, async (req, res, next) => {
  try {
    if (stripeService.paymentMode === 'mock') {
      setFlash(res, 'モックモードではStripeダッシュボードは開きません。');
      return res.redirect('/dashboard');
    }
    const link = await stripeService.createExpressDashboardLink(req.user);
    return res.redirect(303, link.url);
  } catch (error) {
    return next(error);
  }
});

app.get('/admin', requireAdmin, (req, res) => {
  const stats = {
    page_count: get('SELECT COUNT(*) AS count FROM pages').count,
    user_count: get('SELECT COUNT(*) AS count FROM users').count,
    open_report_count: get("SELECT COUNT(*) AS count FROM reports WHERE status = 'open'").count,
    ...get(
      `SELECT COUNT(*) AS support_count, COALESCE(SUM(amount), 0) AS total_amount
       FROM supports WHERE status = 'confirmed' AND payment_mode = '${currentPaymentMode}'`,
    ),
  };
  const recentSupports = query(
    `SELECT supports.*, pages.name AS page_name FROM supports
     JOIN pages ON pages.id = supports.page_id
     WHERE supports.payment_mode = '${currentPaymentMode}'
     ORDER BY supports.id DESC LIMIT 50`,
  );
  const recentPayouts = query(
    `SELECT payouts.*, users.display_name, users.email FROM payouts
     JOIN users ON users.id = payouts.user_id
     ORDER BY payouts.id DESC LIMIT 20`,
  );
  const payoutRun = req.query.payouts === 'done'
    ? { paidCount: Number(req.query.count || 0), paidTotal: Number(req.query.total || 0) }
    : null;
  const disputes = query('SELECT * FROM disputes ORDER BY id DESC LIMIT 20');
  return render(req, res, '運営管理', views.adminDashboard({ stats, recentSupports, recentPayouts, disputes, csrfToken: req.csrfToken, payoutRun, lang: req.lang }));
});

app.post('/admin/payouts/run', requireCsrf, requireAdmin, async (req, res, next) => {
  try {
    const results = await stripeService.runMonthlyPayouts();
    const paid = results.filter((r) => r.amount > 0);
    const total = paid.reduce((sum, r) => sum + r.amount, 0);
    return res.redirect(303, `/admin?payouts=done&count=${paid.length}&total=${total}`);
  } catch (error) {
    return next(error);
  }
});

app.get('/admin/reports', requireAdmin, (req, res) => {
  const category = REPORT_CATEGORIES.includes(req.query.category) ? req.query.category : '';
  const reports = category
    ? query('SELECT * FROM reports WHERE category = ? ORDER BY id DESC', category)
    : query('SELECT * FROM reports ORDER BY id DESC');
  return render(req, res, '報告一覧', views.adminReports({ reports, category, lang: req.lang }));
});

app.get('/admin/reports/:id', requireAdmin, (req, res, next) => {
  const report = get('SELECT * FROM reports WHERE id = ?', Number(req.params.id));
  if (!report) {
    const error = new Error('報告が見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  const linkedSupport = report.support_id ? get('SELECT * FROM supports WHERE id = ?', report.support_id) : null;
  return render(req, res, '報告の詳細', views.adminReportDetail({ report, support: linkedSupport, csrfToken: req.csrfToken, lang: req.lang }));
});

app.post('/admin/reports/:id/status', requireCsrf, requireAdmin, (req, res, next) => {
  try {
    const report = get('SELECT * FROM reports WHERE id = ?', Number(req.params.id));
    if (!report) {
      const error = new Error('報告が見つかりませんでした。');
      error.status = 404;
      throw error;
    }
    const status = req.body.status === 'done' ? 'done' : 'open';
    run('UPDATE reports SET status = ? WHERE id = ?', status, report.id);
    setFlash(res, '報告の状態を更新しました。');
    return res.redirect(`/admin/reports/${report.id}`);
  } catch (error) {
    return next(error);
  }
});

app.post('/admin/supports/:id/refund', requireCsrf, requireAdmin, async (req, res, next) => {
  try {
    const support = get('SELECT * FROM supports WHERE id = ?', Number(req.params.id));
    if (!support) {
      const error = new Error('支援が見つかりませんでした。');
      error.status = 404;
      throw error;
    }
    if (support.payment_mode !== 'stripe' || support.status !== 'confirmed') {
      throw new Error('この支援は返金できる状態ではありません。');
    }
    const standardAmount = Math.floor(support.amount * 0.964);
    let refundAmount = req.body.full_refund === '1' ? support.amount : standardAmount;
    if (req.body.amount) {
      const parsed = Number(req.body.amount);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= support.amount) refundAmount = parsed;
    }
    await stripeService.refundSupport({ support, refundAmount });
    setFlash(res, `支援 #${support.id} に ${refundAmount.toLocaleString('ja-JP')} 円を返金しました。`);
    return res.redirect('/admin');
  } catch (error) {
    return next(error);
  }
});

app.get('/admin/pages', requireAdmin, (req, res) => {
  const pages = query(
    `SELECT p.id, p.name, p.created_at,
            u.display_name AS creator_name, u.email AS creator_email,
            COALESCE(s.support_count, 0) AS support_count,
            COALESCE(s.total_received, 0) AS total_received
     FROM pages p
     JOIN users u ON u.id = p.user_id
     LEFT JOIN (
       SELECT page_id, COUNT(*) AS support_count, SUM(amount) AS total_received
       FROM supports WHERE status = 'confirmed' AND payment_mode = '${currentPaymentMode}' GROUP BY page_id
     ) s ON s.page_id = p.id
     ORDER BY p.id ASC`,
  );
  return render(req, res, 'ページ一覧', views.adminPages({ pages, lang: req.lang }));
});

app.get('/admin/pages/:id/delete', requireAdmin, (req, res, next) => {
  const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
  if (!page) {
    const error = new Error('ページが見つかりませんでした。');
    error.status = 404;
    return next(error);
  }
  return render(req, res, 'ページを削除（運営）', views.adminPageDeleteConfirm({ csrfToken: req.csrfToken, page, lang: req.lang }));
});

app.post('/admin/pages/:id/delete', requireCsrf, requireAdmin, (req, res, next) => {
  try {
    const page = get('SELECT * FROM pages WHERE id = ?', Number(req.params.id));
    if (!page) {
      const error = new Error('ページが見つかりませんでした。');
      error.status = 404;
      throw error;
    }
    // 所有者による削除と同じ扱い：posts/supports は CASCADE で消え、
    // reports.page_id は SET NULL で報告だけが残る。
    run('DELETE FROM pages WHERE id = ?', page.id);
    setFlash(res, 'ページを削除しました。');
    return res.redirect('/admin/pages');
  } catch (error) {
    return next(error);
  }
});

app.get('/report', (req, res) => {
  render(req, res, 'トラブル報告', views.reportForm({
    lang: req.lang,
    csrfToken: req.csrfToken,
    supportId: cleanText(req.query.support_id, 20),
    pageId: cleanText(req.query.page_id, 20),
  }));
});

app.post('/reports', requireCsrf, rateLimit('report', 20, 60 * 60 * 1000), (req, res, next) => {
  try {
    const category = cleanText(req.body.category, 40);
    if (!REPORT_CATEGORIES.includes(category)) throw new Error('分類が正しくありません。');
    const targetInfo = cleanText(req.body.targetInfo, 300);
    const body = cleanText(req.body.body, 1000);
    if (!targetInfo || !body) throw new Error('対象を特定する情報と内容を入力してください。');
    let supportId = Number(req.body.supportId) || null;
    let pageId = Number(req.body.pageId) || null;
    if (supportId) {
      const support = get('SELECT * FROM supports WHERE id = ?', supportId);
      if (!support) throw new Error('指定された支援IDが見つかりませんでした。');
      pageId = support.page_id;
    } else if (pageId) {
      const page = get('SELECT * FROM pages WHERE id = ?', pageId);
      if (!page) throw new Error('指定されたページIDが見つかりませんでした。');
    } else {
      supportId = null;
      pageId = null;
    }
    run(
      `INSERT INTO reports(category, support_id, page_id, target_info, reporter_name, contact, body)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      category,
      supportId,
      pageId,
      targetInfo,
      cleanText(req.body.reporterName, 40) || null,
      cleanText(req.body.contact, 120) || null,
      body,
    );
    setFlash(res, '報告を受け付けました。');
    return res.redirect('/');
  } catch (error) {
    return next(error);
  }
});

const legalFiles = {
  '/terms': ['利用規約', 'terms.md'],
  '/privacy': ['プライバシーポリシー', 'privacy.md'],
  '/tokushoho': ['特定商取引法に基づく表記', 'tokushoho.md'],
};
for (const [route, [title, file]] of Object.entries(legalFiles)) {
  app.get(route, (req, res, next) => {
    try {
      let markdown;
      if (req.lang === 'en') {
        const enFile = file.replace(/\.md$/, '.en.md');
        try {
          markdown = fs.readFileSync(path.join(__dirname, '..', 'legal', enFile), 'utf8');
        } catch { markdown = null; }
      }
      if (markdown == null) {
        markdown = fs.readFileSync(path.join(__dirname, '..', 'legal', file), 'utf8');
      }
      const html = marked.parse(markdown);
      return render(req, res, title, views.legalPage({ html }));
    } catch (error) {
      return next(error);
    }
  });
}

app.use((req, res) => {
  render(req, res, 'ページが見つかりません', views.simplePage({
    heading: tr(req, 'ページが見つかりませんでした'),
    body: tr(req, 'URLを確認して、もう一度お試しください。'),
    lang: req.lang,
  }), 404);
});

app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = error.status || 400;
  if (status >= 500) console.error(error);
  const message = status >= 500 ? '処理中に問題が発生しました。時間をおいてもう一度お試しください。' : error.message;
  if (req.path.startsWith('/webhooks/')) return res.status(status).json({ error: message });
  return render(req, res, 'エラー', views.simplePage({
    heading: tr(req, status === 404 ? 'ページが見つかりませんでした' : '処理できませんでした'),
    body: tr(req, message),
    href: req.get('referer') || '/',
    linkText: tr(req, '前の画面へ戻る'),
    lang: req.lang,
  }), status);
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ベーシックファンカム listening on http://localhost:${PORT} (${stripeService.paymentMode}${stripeService.paymentMode === 'stripe' ? `/${stripeService.stripeKeyMode}` : ''} mode)`);
  });
}

module.exports = { app, confirmSupport, markSupport, handleStripeEvent };
