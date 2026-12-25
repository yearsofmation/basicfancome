'use strict';

function yen(value) {
  return `¥${Math.round(value).toLocaleString('ja-JP')}`;
}

// utils.js の CONFIRM_CHECKBOX_THRESHOLD / AMOUNT_REENTRY_THRESHOLD と一致させること。
const CONFIRM_CHECKBOX_THRESHOLD = 10_000;
const AMOUNT_REENTRY_THRESHOLD = 100_000;

function updateBreakdown() {
  const input = document.querySelector('#support-amount');
  if (!input) return;
  const amount = Number(input.value || 0);
  const valid = Number.isInteger(amount) && amount >= 100 && amount <= 1_000_000;
  const fee = valid ? Math.round(amount * 0.064) : 0;
  const stripeFee = valid ? Math.round(amount * 0.036) : 0;
  const share = valid ? amount - fee - stripeFee : 0;
  const shareEl = document.querySelector('#creator-share');
  const feeEl = document.querySelector('#platform-fee');
  const stripeFeeEl = document.querySelector('#stripe-fee');
  if (stripeFeeEl) stripeFeeEl.textContent = yen(stripeFee);
  if (shareEl) shareEl.textContent = yen(share);
  if (feeEl) feeEl.textContent = yen(fee);
  updateConfirmGuards(valid ? amount : 0);
}

// 誤送金予防：金額に応じて確認チェック／再入力欄を表示し、
// チェック必須・再入力必須をフォーム側でも効かせる（サーバー側でも検証する）。
function updateConfirmGuards(amount) {
  const confirmDisplay = document.querySelector('#confirm-amount-display');
  if (confirmDisplay) confirmDisplay.textContent = yen(amount || 0);

  const checkboxRow = document.querySelector('#confirm-checkbox-row');
  const checkbox = document.querySelector('#confirm-amount-check');
  const needsCheckbox = amount >= CONFIRM_CHECKBOX_THRESHOLD;
  if (checkboxRow) checkboxRow.hidden = !needsCheckbox;
  if (checkbox) checkbox.required = needsCheckbox;

  const reentryRow = document.querySelector('#confirm-reentry-row');
  const reentry = document.querySelector('#amount-reentry');
  const needsReentry = amount >= AMOUNT_REENTRY_THRESHOLD;
  if (reentryRow) reentryRow.hidden = !needsReentry;
  if (reentry) reentry.required = needsReentry;
}

document.addEventListener('input', (event) => {
  if (event.target.id === 'support-amount') updateBreakdown();
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-amount]');
  if (!button) return;
  const input = document.querySelector('#support-amount');
  if (!input) return;
  input.value = button.dataset.amount;
  updateBreakdown();
  input.focus();
});

// 再入力欄は、一致しないまま送信しようとしたらブラウザ側でも止める。
document.addEventListener('submit', (event) => {
  const form = event.target.closest('.support-form');
  if (!form) return;
  const input = form.querySelector('#support-amount');
  const reentry = form.querySelector('#amount-reentry');
  if (!input || !reentry) return;
  const amount = Number(input.value || 0);
  if (amount >= AMOUNT_REENTRY_THRESHOLD && Number(reentry.value || 0) !== amount) {
    reentry.setCustomValidity(reentry.dataset.mismatchMessage || 'Amount does not match.');
    reentry.reportValidity();
    event.preventDefault();
  } else {
    reentry.setCustomValidity('');
  }
});

updateBreakdown();
