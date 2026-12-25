'use strict';

const Stripe = require('stripe');
const { get, run, query } = require('./db');
const { decidePayoutAmount } = require('./utils');

const requestedMode = (process.env.PAYMENT_MODE || 'auto').toLowerCase();
// 2026-12-25: FlyのSecrets画面で誤って名前「Basicfancome」で登録された実キーを救済するため、
// STRIPE_SECRET_KEY が無い場合だけ、その名前もフォールバックとして読む。
const secretKey = (process.env.STRIPE_SECRET_KEY || process.env.Basicfancome || '').trim();
const publishableKey = (process.env.STRIPE_PUBLISHABLE_KEY || '').trim();
const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
// 通常アカウント用とConnect用の2つのエンドポイントは署名シークレットが別になるため、
// 両方を受けられるよう複数シークレットを許容する（2026-12-25、エンドポイントを2本登録したため）
const webhookSecrets = [webhookSecret, (process.env.STRIPE_WEBHOOK_SECRET_CONNECT || '').trim()].filter(Boolean);

if (!['auto', 'mock', 'stripe'].includes(requestedMode)) {
  throw new Error('PAYMENT_MODE must be auto, mock, or stripe.');
}
if (requestedMode === 'stripe' && !secretKey) {
  throw new Error('PAYMENT_MODE=stripe requires STRIPE_SECRET_KEY.');
}

const paymentMode = requestedMode === 'mock' || (requestedMode === 'auto' && !secretKey) ? 'mock' : 'stripe';
const stripe = paymentMode === 'stripe' ? new Stripe(secretKey) : null;
const stripeKeyMode = (secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_')) ? 'test' : (secretKey.startsWith('sk_live_') || secretKey.startsWith('rk_live_')) ? 'live' : paymentMode === 'mock' ? 'mock' : 'unknown';

function appUrl(req) {
  const configured = (process.env.APP_URL || '').replace(/\/$/, '');
  if (configured) return configured;
  const protocol = req?.protocol || 'http';
  const host = req?.get ? req.get('host') : 'localhost:3000';
  return `${protocol}://${host}`;
}

function syncAccount(account) {
  if (!account?.id) return;
  run(
    `UPDATE users SET
       stripe_charges_enabled = ?,
       stripe_payouts_enabled = ?,
       stripe_details_submitted = ?,
       updated_at = CURRENT_TIMESTAMP
     WHERE stripe_account_id = ?`,
    account.charges_enabled ? 1 : 0,
    account.payouts_enabled ? 1 : 0,
    account.details_submitted ? 1 : 0,
    account.id,
  );
}

async function createConnectAccount(user) {
  if (!stripe) return null;
  if (user.stripe_account_id) {
    const existing = await stripe.accounts.retrieve(user.stripe_account_id);
    syncAccount(existing);
    // 既存口座も手動振込スケジュールへ寄せる（固定費対策。失敗しても連携自体は止めない）。
    if (existing.settings?.payouts?.schedule?.interval !== 'manual') {
      try {
        await stripe.accounts.update(existing.id, {
          settings: { payouts: { schedule: { interval: 'manual' } } },
        });
      } catch (error) {
        console.error('payout schedule migration failed', existing.id, error.message);
      }
    }
    return existing;
  }
  // 2026-12-25: 旧来の type:'express' 指定は新しいAPIバージョンで拒否される
  // （platform が losses collector の場合に type フィールド使用不可）。
  // controller 指定に移行: ダッシュボードは Express、要件収集は Stripe、
  // 損失（支払い）は Stripe、Stripe手数料の負担者は application（プラットフォーム）。
  // 方式B（2026-12-25）: fees.payer='account' にし、決済手数料・紛争手数料は
  // Stripeが受け取り手側から徴収する（運営が紛争手数料¥1,500/件やConnect固定費を
  // 被らない構成）。運営手数料は application_fee 6.4%、受け取り手の手元は90%。
  const account = await stripe.accounts.create({
    country: 'JP',
    email: user.email,
    business_type: 'individual',
    controller: {
      stripe_dashboard: { type: 'express' },
      requirement_collection: 'stripe',
      losses: { payments: 'stripe' },
      fees: { payer: 'account' },
    },
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
    // 振込は自動にせず手動スケジュールにする。支払いは運営の月次バッチ
    // （runMonthlyPayouts）が最低振込額以上のときだけ実行する。
    // Stripe Connectの固定費（アクティブ口座¥200/月・振込¥250/回）で
    // 少額振込が赤字になるのを防ぐため（2026-12-25）。
    settings: {
      payouts: { schedule: { interval: 'manual' } },
    },
    metadata: { basicfancome_user_id: String(user.id) },
  });
  run(
    'UPDATE users SET stripe_account_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    account.id,
    user.id,
  );
  syncAccount(account);
  return account;
}

async function createOnboardingLink(user, req) {
  const account = await createConnectAccount(user);
  const base = appUrl(req);
  return stripe.accountLinks.create({
    account: account.id,
    refresh_url: `${base}/connect/refresh`,
    return_url: `${base}/connect/return`,
    type: 'account_onboarding',
  });
}

async function refreshConnectAccount(user) {
  if (!stripe || !user.stripe_account_id) return user;
  const account = await stripe.accounts.retrieve(user.stripe_account_id);
  syncAccount(account);
  return get('SELECT * FROM users WHERE id = ?', user.id);
}

async function createExpressDashboardLink(user) {
  if (!stripe || !user.stripe_account_id) throw new Error('Stripe受け取り設定が未完了です。');
  return stripe.accounts.createLoginLink(user.stripe_account_id);
}

async function createTipCheckout({ req, support, page, creatorUser, checkoutToken }) {
  if (!stripe) throw new Error('Stripeが設定されていません。');
  if (!creatorUser.stripe_account_id) throw new Error('受け取り側のStripe設定が未完了です。');
  const base = appUrl(req);
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      locale: 'ja',
      // 10,000円以上は3Dセキュアを明示要求する（不正利用の紛争責任を発行会社へ移す）。
      ...(support.amount >= 10000
        ? { payment_method_options: { card: { request_three_d_secure: 'any' } } }
        : {}),
      payment_method_types: ['card'],
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'jpy',
            unit_amount: support.amount,
            product_data: {
              name: `${page.name}への支援`,
              description: '対価を約束しない一回の支援です。',
              metadata: { basicfancome_page_id: String(page.id) },
            },
          },
        },
      ],
      metadata: {
        basicfancome_support_id: String(support.id),
      },
      payment_intent_data: {
        application_fee_amount: support.fee_amount,
        description: `ベーシックファンカム支援 #${support.id}`,
        metadata: {
          basicfancome_support_id: String(support.id),
          basicfancome_page_id: String(page.id),
        },
      },
      success_url: `${base}/support/success?support_id=${support.id}&token=${encodeURIComponent(checkoutToken)}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/support/cancel?support_id=${support.id}&token=${encodeURIComponent(checkoutToken)}`,
      expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
    },
    { stripeAccount: creatorUser.stripe_account_id },
  );
  run(
    `UPDATE supports SET stripe_checkout_session_id = ?, stripe_account_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    session.id,
    creatorUser.stripe_account_id,
    support.id,
  );
  return session;
}

// 月次振込バッチ: 保留明け・未返金の支援について、受け取り手ごとに
// 「アプリ側の支払可能額 − 振込済み合計」と「Stripe側の利用可能残高」の小さい方を、
// 最低振込額（¥10,000）以上の場合だけ銀行口座へ振り込む。
// 運営による返金（誤送金の取消し等）。refund_application_fee: true で運営手数料も
// 受け取り手へ戻すため、返金で受け取り手が持ち出しになることはない（Claude/GPT監査 2026-12-25）。
// 支援者が負担するのは Stripe が戻さない決済手数料 3.6% 相当のみ（規約第9条）。
async function refundSupport({ support, refundAmount }) {
  if (!stripe) throw new Error('Stripeが設定されていません。');
  if (!support.stripe_charge_id) throw new Error('Stripeの決済IDが未記録のため、返金できません。');
  const refund = await stripe.refunds.create(
    {
      charge: support.stripe_charge_id,
      amount: refundAmount,
      refund_application_fee: true,
    },
    { stripeAccount: support.stripe_account_id },
  );
  run(
    `UPDATE supports SET status = 'refunded', refunded_amount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    refundAmount,
    support.id,
  );
  return refund;
}

async function runMonthlyPayouts() {
  if (!stripe) return [];
  const creators = query(
    `SELECT * FROM users
     WHERE stripe_account_id IS NOT NULL AND stripe_payouts_enabled = 1`,
  );
  const results = [];
  for (const creator of creators) {
    try {
      const releasable = get(
        `SELECT COALESCE(SUM(supports.creator_amount), 0) AS total
         FROM supports JOIN pages ON pages.id = supports.page_id
         WHERE pages.user_id = ?
           AND supports.status = 'confirmed'
           AND supports.payment_mode = 'stripe'
           AND supports.available_at IS NOT NULL
           AND supports.available_at <= CURRENT_TIMESTAMP
           AND NOT EXISTS (
             SELECT 1 FROM disputes
             WHERE disputes.support_id = supports.id AND disputes.status != 'won'
           )`,
        creator.id,
      ).total;
      const oldest = get(
        `SELECT MIN(supports.available_at) AS oldest
         FROM supports JOIN pages ON pages.id = supports.page_id
         WHERE pages.user_id = ?
           AND supports.status = 'confirmed'
           AND supports.payment_mode = 'stripe'
           AND supports.available_at IS NOT NULL
           AND supports.available_at <= CURRENT_TIMESTAMP
           AND NOT EXISTS (
             SELECT 1 FROM disputes
             WHERE disputes.support_id = supports.id AND disputes.status != 'won'
           )`,
        creator.id,
      ).oldest;
      const alreadyPaid = get(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM payouts WHERE user_id = ?',
        creator.id,
      ).total;
      const balance = await stripe.balance.retrieve({ stripeAccount: creator.stripe_account_id });
      const available = (balance.available || [])
        .filter((entry) => entry.currency === 'jpy')
        .reduce((sum, entry) => sum + entry.amount, 0);
      let amount = decidePayoutAmount({
        releasableAmount: releasable - alreadyPaid,
        stripeAvailableAmount: available,
      });
      // 60日超えスイープ：受け取り可能になってから60日を超えた残高は、最低額未満でも
      // 振り込む（日本の決済慣行上、資金を90日超留め置かないための措置）。
      if (!amount && releasable - alreadyPaid > 0 && oldest) {
        const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
        const oldestDate = new Date(`${oldest.replace(' ', 'T')}Z`);
        if (oldestDate <= cutoff) {
          amount = Math.min(releasable - alreadyPaid, available);
        }
      }
      if (!amount) {
        results.push({ userId: creator.id, amount: 0 });
        continue;
      }
      const payout = await stripe.payouts.create(
        { amount, currency: 'jpy' },
        { stripeAccount: creator.stripe_account_id },
      );
      run(
        'INSERT INTO payouts (user_id, stripe_account_id, stripe_payout_id, amount) VALUES (?, ?, ?, ?)',
        creator.id,
        creator.stripe_account_id,
        payout.id,
        amount,
      );
      results.push({ userId: creator.id, amount, payoutId: payout.id });
    } catch (error) {
      results.push({ userId: creator.id, amount: 0, error: error.message });
    }
  }
  return results;
}

function constructWebhookEvent(rawBody, signature) {
  if (!stripe) throw new Error('Stripeが設定されていません。');
  if (!webhookSecrets.length) throw new Error('STRIPE_WEBHOOK_SECRETが設定されていません。');
  let lastError;
  for (const secret of webhookSecrets) {
    try {
      return stripe.webhooks.constructEvent(rawBody, signature, secret);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

// 診断用: Stripe関連の環境変数について「名前」と「値の種類（接頭辞の分類）」だけを返す。
// 値そのものは絶対に返さない。どの名前でどの種類のキーが入っているかを切り分けるため。
function classifySecretValue(v) {
  const s = String(v || '').trim();
  if (!s) return 'empty';
  if (s.startsWith('rk_live_')) return 'rk_live';
  if (s.startsWith('sk_live_')) return 'sk_live';
  if (s.startsWith('pk_live_')) return 'pk_live';
  if (s.startsWith('rk_test_')) return 'rk_test';
  if (s.startsWith('sk_test_')) return 'sk_test';
  if (s.startsWith('pk_test_')) return 'pk_test';
  if (s.startsWith('whsec_')) return 'whsec';
  return 'other';
}
const envKeyReport = Object.keys(process.env)
  .filter((k) => /STRIPE|BASICFANCOME/i.test(k))
  .sort()
  .map((k) => ({ name: k, kind: classifySecretValue(process.env[k]) }));

module.exports = {
  paymentMode,
  stripeKeyMode,
  secretKeyConfigured: Boolean(secretKey),
  envKeyReport,
  stripe,
  publishableKeyConfigured: Boolean(publishableKey),
  webhookConfigured: Boolean(webhookSecret),
  appUrl,
  syncAccount,
  createConnectAccount,
  createOnboardingLink,
  refreshConnectAccount,
  createExpressDashboardLink,
  createTipCheckout,
  runMonthlyPayouts,
  refundSupport,
  constructWebhookEvent,
};
