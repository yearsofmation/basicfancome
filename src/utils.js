'use strict';

const crypto = require('node:crypto');

const CATEGORIES = [
  '学生',
  'シングルマザー',
  'アーティスト',
  'ただ何もしたくない人',
  'プログラマー',
  'ゲーム開発者',
  '個人事業主',
  'その他',
];

const REPORT_CATEGORIES = [
  '返金',
  '誤送金（金額の間違い）',
  '不正利用の疑い',
  'なりすまし報告',
  '未成年の課金について',
  'その他',
];

const SNS_SERVICES = [
  { key: 'x', label: 'X', hosts: ['x.com', 'twitter.com'] },
  { key: 'youtube', label: 'YouTube', hosts: ['youtube.com', 'www.youtube.com', 'youtu.be'] },
  { key: 'twitch', label: 'Twitch', hosts: ['twitch.tv', 'www.twitch.tv'] },
  { key: 'instagram', label: 'Instagram', hosts: ['instagram.com', 'www.instagram.com'] },
];

const MIN_AMOUNT = 100;
const MAX_AMOUNT = 100_000;
// 方式B（2026-12-25）: 手数料の徴収をStripe側に寄せ、運営手数料は 6.4%。
// 決済手数料 3.6% はStripeが受け取り手側から徴収する。受け取り手の手元は
// 90% で不変。紛争手数料（1件¥1,500）も受け取り手負担になる構成。
const FEE_RATE = 0.064;
const STRIPE_FEE_RATE = 0.036;
const HOLD_DAYS = 3;
const LARGE_AMOUNT_THRESHOLD = 50_000;
const LARGE_HOLD_DAYS = 14;

// 破産リスク対策（2026-12-25、ユーザー指示「破産させるような仕組みは組まない」）:
// Stripe Connectは「振込があった月のアクティブ口座 ¥200/月」「振込1回 ¥250+0.25%」の
// 固定費がかかる。少額の振込を頻発させると手数料だけで赤字になるため、
// 振込は月1回に集約し、支払可能額がこの金額未満なら振り込まず翌月へ繰り越す。
const MIN_PAYOUT_AMOUNT = 10_000;

// 振込額の決定：アプリ側の支払可能額（保留明け・未返金）とStripe側の利用可能残高の小さい方。
// 最低振込額に満たなければ 0（振込しない）。
function decidePayoutAmount({ releasableAmount = 0, stripeAvailableAmount = 0, minPayout = MIN_PAYOUT_AMOUNT } = {}) {
  const amount = Math.min(Math.max(0, Math.floor(releasableAmount)), Math.max(0, Math.floor(stripeAvailableAmount)));
  return amount >= minPayout ? amount : 0;
}

function holdDaysFor(amount) {
  return amount >= LARGE_AMOUNT_THRESHOLD ? LARGE_HOLD_DAYS : HOLD_DAYS;
}

// 誤送金予防の確認ガード（mistake-policy.md の予防UI）。
// 金額が大きいほど、間違いの被害も大きくなるため段階を上げる。
const CONFIRM_CHECKBOX_THRESHOLD = 10_000;
const AMOUNT_REENTRY_THRESHOLD = 100_000;

function requiresConfirmCheckbox(amount) {
  return Number(amount) >= CONFIRM_CHECKBOX_THRESHOLD;
}

function requiresAmountReentry(amount) {
  return Number(amount) >= AMOUNT_REENTRY_THRESHOLD;
}

// 支援送信時の確認ガードをサーバー側でも検証する。
// ブラウザ側の表示制御だけに頼ると、直接POSTで素通りできてしまうため。
function validateSupportConfirmation(amount, { amountConfirmed = false, reenteredAmount = null } = {}) {
  if (requiresConfirmCheckbox(amount) && amountConfirmed !== true) {
    throw new Error('金額と送り先の確認が必要です。確認チェックを入れてください。');
  }
  if (requiresAmountReentry(amount)) {
    const reentered = Number(reenteredAmount);
    if (!Number.isInteger(reentered) || reentered !== Number(amount)) {
      throw new Error('確認のため再入力した金額が、支援金額と一致しません。');
    }
  }
}

function splitFee(amount) {
  const feeAmount = Math.round(amount * FEE_RATE);
  const stripeFeeAmount = Math.round(amount * STRIPE_FEE_RATE);
  return { feeAmount, stripeFeeAmount, creatorAmount: amount - feeAmount - stripeFeeAmount };
}

function validateAmount(value) {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    throw new Error(`金額は¥${MIN_AMOUNT.toLocaleString('ja-JP')}から¥${MAX_AMOUNT.toLocaleString('ja-JP')}の整数で入力してください。`);
  }
  return amount;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatYen(value, lang = 'ja') {
  return `¥${Number(value || 0).toLocaleString(lang === 'en' ? 'en-US' : 'ja-JP')}`;
}

function formatDate(value, lang = 'ja') {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ja-JP', {
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo',
  }).format(date);
}

function formatDateOnly(value, lang = 'ja') {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (lang === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Asia/Tokyo',
    }).format(date);
  }
  const parts = new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo',
  }).formatToParts(date);
  const pick = (type) => (parts.find((part) => part.type === type) || {}).value || '';
  return `${pick('year')}/${pick('month')}/${pick('day')}`;
}

function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * 24 * 60 * 60 * 1000);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function hashIdentifier(value) {
  return crypto.createHash('sha256').update(String(value).trim().toLowerCase()).digest('hex');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, 64);
  return `scrypt:${salt.toString('base64url')}:${derived.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltText, hashText] = String(stored).split(':');
    if (scheme !== 'scrypt' || !saltText || !hashText) return false;
    const expected = Buffer.from(hashText, 'base64url');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltText, 'base64url'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function cleanText(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function parseLinks(body) {
  const links = [];
  for (const service of SNS_SERVICES) {
    const raw = cleanText(body[`link_${service.key}`], 500);
    if (!raw) continue;
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(`${service.label}のURL形式が正しくありません。`);
    }
    if (url.protocol !== 'https:' || !service.hosts.includes(url.hostname.toLowerCase())) {
      throw new Error(`${service.label}の正しいURLを入力してください。`);
    }
    links.push({ service: service.label, key: service.key, url: url.toString() });
  }
  return links;
}

function parseStoredLinks(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((link) => link && typeof link.service === 'string' && typeof link.url === 'string')
      .map((link) => ({ service: link.service, key: link.key || '', url: link.url }));
  } catch {
    return [];
  }
}

// 運営管理画面（/admin）に入れるのは、管理者リストに載ったメールアドレスの
// ログイン利用者だけ。リストは環境変数 ADMIN_EMAILS（カンマ区切り）で上書きでき、
// 未設定・空のときは運営者本人のアカウントをデフォルトにする。
const DEFAULT_ADMIN_EMAILS = ['yearsofmation@gmail.com'];

function adminEmails(envValue = process.env.ADMIN_EMAILS) {
  const parsed = String(envValue ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return parsed.length ? parsed : [...DEFAULT_ADMIN_EMAILS];
}

function isAdminUser(user, envValue) {
  if (!user || !user.email) return false;
  return adminEmails(envValue).includes(String(user.email).trim().toLowerCase());
}

function supportAvailability(support, now = new Date()) {
  if (!support || support.status !== 'confirmed') return support?.status || 'pending';
  return new Date(support.available_at).getTime() <= now.getTime() ? 'available' : 'holding';
}

module.exports = {
  CATEGORIES,
  REPORT_CATEGORIES,
  SNS_SERVICES,
  MIN_AMOUNT,
  MAX_AMOUNT,
  FEE_RATE,
  HOLD_DAYS,
  LARGE_AMOUNT_THRESHOLD,
  LARGE_HOLD_DAYS,
  holdDaysFor,
  MIN_PAYOUT_AMOUNT,
  decidePayoutAmount,
  CONFIRM_CHECKBOX_THRESHOLD,
  AMOUNT_REENTRY_THRESHOLD,
  requiresConfirmCheckbox,
  requiresAmountReentry,
  validateSupportConfirmation,
  splitFee,
  validateAmount,
  escapeHtml,
  formatYen,
  formatDate,
  formatDateOnly,
  addDays,
  randomToken,
  hashToken,
  hashIdentifier,
  hashPassword,
  verifyPassword,
  cleanText,
  DEFAULT_ADMIN_EMAILS,
  adminEmails,
  isAdminUser,
  parseLinks,
  parseStoredLinks,
  supportAvailability,
};
