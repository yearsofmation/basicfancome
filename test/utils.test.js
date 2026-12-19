'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  splitFee,
  validateAmount,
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
