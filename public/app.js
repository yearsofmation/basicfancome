'use strict';

function yen(value) {
  return `¥${Math.round(value).toLocaleString('ja-JP')}`;
}

function updateBreakdown() {
  const input = document.querySelector('#support-amount');
  if (!input) return;
  const amount = Number(input.value || 0);
  const valid = Number.isInteger(amount) && amount >= 100 && amount <= 1_000_000;
  const fee = valid ? Math.round(amount * 0.15) : 0;
  const share = valid ? amount - fee : 0;
  const shareEl = document.querySelector('#creator-share');
  const feeEl = document.querySelector('#platform-fee');
  if (shareEl) shareEl.textContent = yen(share);
  if (feeEl) feeEl.textContent = yen(fee);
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

updateBreakdown();
