'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  splitFee,
  validateAmount,
  requiresConfirmCheckbox,
  requiresAmountReentry,
  validateSupportConfirmation,
  REPORT_CATEGORIES,
  hashPassword,
  verifyPassword,
  parseLinks,
} = require('../src/utils');

test('fee split is 90 percent creator, 6.4 percent platform, 3.6 percent Stripe', () => {
  assert.deepEqual(splitFee(1000), { feeAmount: 64, stripeFeeAmount: 36, creatorAmount: 900 });
  assert.deepEqual(splitFee(100), { feeAmount: 6, stripeFeeAmount: 4, creatorAmount: 90 });
  assert.deepEqual(splitFee(101), { feeAmount: 6, stripeFeeAmount: 4, creatorAmount: 91 });
});

test('amount accepts only integers from 100 to 100,000 yen', () => {
  assert.equal(validateAmount('100'), 100);
  assert.equal(validateAmount('100000'), 100_000);
  assert.throws(() => validateAmount('99'));
  assert.throws(() => validateAmount('100001'));
  assert.throws(() => validateAmount('100.5'));
});

test('confirm checkbox is required from 10,000 yen', () => {
  assert.equal(requiresConfirmCheckbox(9_999), false);
  assert.equal(requiresConfirmCheckbox(10_000), true);
  assert.equal(requiresConfirmCheckbox(100_000), true);
  assert.equal(requiresConfirmCheckbox('10000'), true);
});

test('amount re-entry is required from 100,000 yen', () => {
  assert.equal(requiresAmountReentry(99_999), false);
  assert.equal(requiresAmountReentry(100_000), true);
  assert.equal(requiresAmountReentry(1_000_000), true);
});

test('support confirmation guard enforces checkbox and re-entry on the server side', () => {
  // Small tips need neither guard.
  assert.doesNotThrow(() => validateSupportConfirmation(500, {}));
  assert.doesNotThrow(() => validateSupportConfirmation(9_999, {}));
  // 10,000+ needs the checkbox.
  assert.throws(() => validateSupportConfirmation(10_000, {}), /確認チェック/);
  assert.throws(() => validateSupportConfirmation(10_000, { amountConfirmed: false }), /確認チェック/);
  assert.doesNotThrow(() => validateSupportConfirmation(10_000, { amountConfirmed: true }));
  // 100,000+ additionally needs a matching re-entered amount.
  assert.throws(() => validateSupportConfirmation(100_000, { amountConfirmed: true }), /一致しません/);
  assert.throws(() => validateSupportConfirmation(100_000, { amountConfirmed: true, reenteredAmount: '99999' }), /一致しません/);
  assert.throws(() => validateSupportConfirmation(100_000, { amountConfirmed: true, reenteredAmount: 'abc' }), /一致しません/);
  assert.doesNotThrow(() => validateSupportConfirmation(100_000, { amountConfirmed: true, reenteredAmount: '100000' }));
});

test('report categories include mistaken tips', () => {
  assert.ok(REPORT_CATEGORIES.includes('誤送金（金額の間違い）'));
});

test('password hashes verify without storing the plain password', () => {
  const stored = hashPassword('correct horse battery staple');
  assert.equal(stored.includes('correct horse'), false);
  assert.equal(verifyPassword('correct horse battery staple', stored), true);
  assert.equal(verifyPassword('wrong password', stored), false);
});

test('SNS links are restricted to the expected HTTPS hosts', () => {
  assert.deepEqual(parseLinks({ link_x: 'https://x.com/example' }), [
    { service: 'X', key: 'x', url: 'https://x.com/example' },
  ]);
  assert.throws(() => parseLinks({ link_x: 'https://example.com/example' }));
  assert.throws(() => parseLinks({ link_youtube: 'http://youtube.com/@example' }));
});

test('payout decision enforces the minimum payout amount', () => {
  const { decidePayoutAmount } = require('../src/utils');
  // Below the ¥10,000 minimum: no payout. The minimum is set above the
  // break-even point under every fee scenario (15% / 10% / 5%), including
  // consumption tax on Stripe fees, so a payout can never lose money.
  assert.equal(decidePayoutAmount({ releasableAmount: 85, stripeAvailableAmount: 85 }), 0);
  assert.equal(decidePayoutAmount({ releasableAmount: 9_999, stripeAvailableAmount: 9_999 }), 0);
  assert.equal(decidePayoutAmount({ releasableAmount: 3_000, stripeAvailableAmount: 3_000 }), 0);
  // At or above: pay the smaller of releasable and Stripe-available.
  assert.equal(decidePayoutAmount({ releasableAmount: 10_000, stripeAvailableAmount: 10_000 }), 10_000);
  assert.equal(decidePayoutAmount({ releasableAmount: 20_000, stripeAvailableAmount: 14_000 }), 14_000);
  assert.equal(decidePayoutAmount({ releasableAmount: 14_000, stripeAvailableAmount: 20_000 }), 14_000);
  assert.equal(decidePayoutAmount({ releasableAmount: -5, stripeAvailableAmount: 10_000 }), 0);
});
