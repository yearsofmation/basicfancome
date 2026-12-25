'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basicfancome-webhook-'));
process.env.DATABASE_PATH = path.join(tempDir, 'webhook.sqlite');
process.env.PAYMENT_MODE = 'stripe';
process.env.STRIPE_SECRET_KEY = 'sk_test_1234567890';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_1234567890';
process.env.APP_URL = 'http://localhost:3000';

const { get, run } = require('../src/db');
const { handleStripeEvent } = require('../src/server');
const { hashToken } = require('../src/utils');

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('checkout.session.completed confirms a support and starts the 3-day hold', () => {
  const user = run(
    `INSERT INTO users(email, password_hash, display_name, agreed_terms_at, adult_confirmed_at, stripe_account_id, stripe_charges_enabled)
     VALUES ('webhook@example.com', 'unused', 'Webhook User', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'acct_test_123', 1)`,
  );
  const page = run(
    `INSERT INTO pages(user_id, name, tagline, activity, bio, category)
     VALUES (?, 'Webhook Page', 'test', 'testing', 'bio', 'その他')`,
    Number(user.lastInsertRowid),
  );
  const support = run(
    `INSERT INTO supports(page_id, supporter_name, supporter_key, amount, fee_amount, creator_amount, status, payment_mode, checkout_token_hash, stripe_checkout_session_id, stripe_account_id)
     VALUES (?, 'Supporter', 'anon:test', 2000, 300, 1700, 'pending', 'stripe', ?, 'cs_test_123', 'acct_test_123')`,
    Number(page.lastInsertRowid),
    hashToken('checkout-token'),
  );
  const supportId = Number(support.lastInsertRowid);

  handleStripeEvent({
    id: 'evt_test_123',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_123',
        payment_status: 'paid',
        payment_intent: 'pi_test_123',
        customer_details: { email: 'supporter@example.com' },
        metadata: { basicfancome_support_id: String(supportId) },
      },
    },
  });

  const saved = get('SELECT * FROM supports WHERE id = ?', supportId);
  assert.equal(saved.status, 'confirmed');
  assert.equal(saved.stripe_payment_intent_id, 'pi_test_123');
  assert.ok(saved.confirmed_at);
  assert.ok(saved.available_at);
  assert.equal(new Date(saved.available_at).getTime() - new Date(saved.confirmed_at).getTime(), 3 * 24 * 60 * 60 * 1000);
  assert.match(saved.supporter_key, /^email:/);
  assert.equal(saved.supporter_key.includes('supporter@example.com'), false);
});

test('webhook confirmation keeps the nickname, message, and ranking opt-out stored at checkout time', () => {
  const user = run(
    `INSERT INTO users(email, password_hash, display_name, agreed_terms_at, adult_confirmed_at, stripe_account_id, stripe_charges_enabled)
     VALUES ('webhook2@example.com', 'unused', 'Webhook User 2', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'acct_test_456', 1)`,
  );
  const page = run(
    `INSERT INTO pages(user_id, name, tagline, activity, bio, category)
     VALUES (?, 'Webhook Page 2', 'test', 'testing', 'bio', 'その他')`,
    Number(user.lastInsertRowid),
  );
  const support = run(
    `INSERT INTO supports(page_id, supporter_name, supporter_key, message, show_in_ranking, amount, fee_amount, creator_amount, status, payment_mode, checkout_token_hash, stripe_checkout_session_id, stripe_account_id)
     VALUES (?, 'ニックネーム', 'name:ニックネーム', '応援メッセージです', 0, 3000, 450, 2550, 'pending', 'stripe', ?, 'cs_test_456', 'acct_test_456')`,
    Number(page.lastInsertRowid),
    hashToken('checkout-token-2'),
  );
  const supportId = Number(support.lastInsertRowid);

  handleStripeEvent({
    id: 'evt_test_456',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_456',
        payment_status: 'paid',
        payment_intent: 'pi_test_456',
        customer_details: { email: 'someone@example.com' },
        metadata: { basicfancome_support_id: String(supportId) },
      },
    },
  });

  const saved = get('SELECT * FROM supports WHERE id = ?', supportId);
  assert.equal(saved.status, 'confirmed');
  assert.equal(saved.supporter_name, 'ニックネーム');
  assert.equal(saved.message, '応援メッセージです');
  assert.equal(saved.show_in_ranking, 0);
});

test('dispute events are recorded and a lost dispute marks the support refunded', () => {
  const user = run(
    `INSERT INTO users(email, password_hash, display_name, agreed_terms_at, adult_confirmed_at, stripe_account_id, stripe_charges_enabled)
     VALUES ('webhook-dispute@example.com', 'unused', 'Dispute User', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'acct_test_dispute', 1)`,
  );
  const page = run(
    `INSERT INTO pages(user_id, name, tagline, activity, bio, category)
     VALUES (?, 'Dispute Page', 'test', 'testing', 'bio', 'その他')`,
    Number(user.lastInsertRowid),
  );
  const support = run(
    `INSERT INTO supports(page_id, supporter_name, supporter_key, amount, fee_amount, creator_amount, status, payment_mode, checkout_token_hash, stripe_charge_id, stripe_payment_intent_id, stripe_account_id)
     VALUES (?, 'Supporter', 'anon:dispute', 5000, 320, 4500, 'confirmed', 'stripe', ?, 'ch_test_dispute', 'pi_test_dispute', 'acct_test_dispute')`,
    Number(page.lastInsertRowid),
    hashToken('checkout-token-dispute'),
  );
  const supportId = Number(support.lastInsertRowid);

  handleStripeEvent({
    id: 'evt_dispute_created',
    type: 'charge.dispute.created',
    data: {
      object: {
        id: 'dp_test_1',
        charge: 'ch_test_dispute',
        payment_intent: 'pi_test_dispute',
        amount: 5000,
        reason: 'fraudulent',
        status: 'needs_response',
      },
    },
  });
  const dispute = get('SELECT * FROM disputes WHERE stripe_dispute_id = ?', 'dp_test_1');
  assert.ok(dispute);
  assert.equal(dispute.support_id, supportId);
  assert.equal(dispute.status, 'open');

  handleStripeEvent({
    id: 'evt_dispute_closed',
    type: 'charge.dispute.closed',
    data: { object: { id: 'dp_test_1', status: 'lost' } },
  });
  assert.equal(get('SELECT status FROM disputes WHERE stripe_dispute_id = ?', 'dp_test_1').status, 'lost');
  assert.equal(get('SELECT status FROM supports WHERE id = ?', supportId).status, 'refunded');
});
