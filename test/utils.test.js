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

test('fee split is 85 percent creator and 15 percent platform', () => {
  assert.deepEqual(splitFee(1000), { feeAmount: 150, creatorAmount: 850 });
  assert.deepEqual(splitFee(100), { feeAmount: 15, creatorAmount: 85 });
  assert.deepEqual(splitFee(101), { feeAmount: 15, creatorAmount: 86 });
});

test('amount accepts only integers from 100 to 1,000,000 yen', () => {
  assert.equal(validateAmount('100'), 100);
  assert.equal(validateAmount('1000000'), 1_000_000);
  assert.throws(() => validateAmount('99'));
  assert.throws(() => validateAmount('1000001'));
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
  assert.doesNotThrow(() => validateSupportConfirmation(1_000_000, { amountConfirmed: true, reenteredAmount: 1_000_000 }));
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
