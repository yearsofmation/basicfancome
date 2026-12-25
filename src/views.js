'use strict';

const {
  CATEGORIES,
  REPORT_CATEGORIES,
  SNS_SERVICES,
  escapeHtml: e,
  formatYen,
  formatDate,
  formatDateOnly,
  supportAvailability,
} = require('./utils');
const { SPONSORS } = require('./sponsors');
const { makeT, categoryLabel, reportCategoryLabel } = require('./i18n');

function csrfField(token) {
  return `<input type="hidden" name="_csrf" value="${e(token)}">`;
}

function modeBadge(paymentMode, stripeKeyMode, t) {
  if (paymentMode === 'mock') return `<span class="mode-badge">${e(t('modeMock'))}</span>`;
  if (stripeKeyMode === 'test') return `<span class="mode-badge test">${e(t('modeStripeTest'))}</span>`;
  return `<span class="mode-badge live">${e(t('modeStripeLive'))}</span>`;
}

function sponsorSection(t) {
  if (!SPONSORS.length) {
    return `<div class="sponsor-slot">${e(t('sponsorSlot'))}<br><span>${e(t('sponsorContact'))}</span></div>`;
  }
  const items = SPONSORS.map((sponsor) => `
        <div class="sponsor-slot">
          <span class="pr-label">PR</span>
          <a class="sponsor-name" href="${e(sponsor.url)}" target="_blank" rel="noopener sponsored">${e(sponsor.name)}</a>
          <span class="sponsor-text">${e(sponsor.text)}</span>
        </div>`).join('');
  return `<div class="sponsor-list">${items}</div>`;
}

function layout({ title, user, isAdmin = false, csrfToken, flash, paymentMode, stripeKeyMode, content, lang = 'ja' }) {
  const t = makeT(lang);
  const flashHtml = flash ? `<div class="flash ${e(flash.type || 'info')}">${e(flash.message)}</div>` : '';
  const langSwitch = lang === 'en'
    ? '<a href="/lang/ja">日本語</a><span class="lang-current">English</span>'
    : '<span class="lang-current">日本語</span><a href="/lang/en">English</a>';
  return `<!doctype html>
<html lang="${lang === 'en' ? 'en' : 'ja'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(title)} | ${e(t('siteName'))}</title>
  <meta name="description" content="${e(t('siteDescription'))}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">
      <img src="/icon.svg" alt="" width="42" height="42">
      <span>${e(t('siteName'))}</span>
    </a>
    <nav>
      <a href="/">${e(t('navFind'))}</a>
      <a href="/report">${e(t('navReport'))}</a>
      ${user ? `<a href="/dashboard">${e(t('navDashboard'))}</a>${isAdmin ? `<a href="/admin">${e(t('navAdmin'))}</a>` : ''}` : `<a href="/login">${e(t('navLogin'))}</a><a class="nav-cta" href="/register">${e(t('navCreate'))}</a>`}
      <span class="lang-switch">${langSwitch}</span>
    </nav>
  </header>
  <div class="mode-row">${modeBadge(paymentMode, stripeKeyMode, t)}</div>
  <main>${flashHtml}${content}</main>
  <footer class="site-footer">
    <div class="footer-grid">
      <section>
        <h2>${e(t('footerAboutH'))}</h2>
        <p><strong>${e(t('footerAboutTheme'))}</strong></p>
        <p>${e(t('footerAboutBody'))}</p>
      </section>
      <section>
        <h2>${e(t('footerSponsorH'))}</h2>
        ${sponsorSection(t)}
      </section>
      <section>
        <h2>${e(t('footerLegalH'))}</h2>
        <p class="footer-links">
          <a href="/terms">${e(t('linkTerms'))}</a>
          <a href="/privacy">${e(t('linkPrivacy'))}</a>
          <a href="/tokushoho">${e(t('linkTokushoho'))}</a>
          <a href="/report">${e(t('linkReport'))}</a>
        </p>
      </section>
    </div>
    <p class="copyright">© ${e(t('siteName'))}</p>
  </footer>
</body>
</html>`;
}

function num(value, lang) {
  return Number(value || 0).toLocaleString(lang === 'en' ? 'en-US' : 'ja-JP');
}

function creatorCard(page, lang = 'ja') {
  const t = makeT(lang);
  return `<article class="creator-card" style="--accent:${e(page.color)}">
    <div class="card-topline"><span class="category">${e(categoryLabel(page.category, lang))}</span><span class="card-id">PAGE ${e(page.id)}</span></div>
    <h3><a href="/pages/${e(page.id)}">${e(page.name)}</a></h3>
    <p class="tagline">${e(page.tagline)}</p>
    <p class="activity">${e(page.activity)}</p>
    <dl class="stats compact">
      <div><dt>${e(t('supporters'))}</dt><dd>${num(page.supporter_count, lang)}</dd></div>
      <div><dt>${e(t('supportCount'))}</dt><dd>${num(page.support_count, lang)}</dd></div>
      <div><dt>${e(t('totalReceived'))}</dt><dd>${formatYen(page.total_received, lang)}</dd></div>
    </dl>
    <a class="text-link" href="/pages/${e(page.id)}">${e(t('viewPage'))}</a>
  </article>`;
}

function rankingSection(dailyRanking, biggestSupports, lang = 'ja') {
  const t = makeT(lang);
  const dailyRows = dailyRanking.length
    ? `<ol class="ranking-list">${dailyRanking.map((row, index) => `<li><span class="rank">${index + 1}</span><span class="rank-name">${e(row.display_name === '匿名' ? t('anonymous') : row.display_name)}</span><span class="rank-amount">${formatYen(row.total_amount, lang)}</span></li>`).join('')}</ol>`
    : `<p class="muted">${e(t('rankingNoneToday'))}</p>`;
  const biggestRows = biggestSupports.length
    ? `<ol class="ranking-list">${biggestSupports.map((row, index) => `<li><span class="rank">${index + 1}</span><span class="rank-name">${e(row.supporter_name || t('anonymous'))}</span><span class="rank-amount">${formatYen(row.amount, lang)}</span><span class="rank-meta">→ <a href="/pages/${e(row.page_id)}">${e(row.page_name)}</a>（${e(formatDateOnly(row.confirmed_at, lang))}）</span></li>`).join('')}</ol>`
    : `<p class="muted">${e(t('rankingNone'))}</p>`;
  return `
  <section class="panel rankings">
    <div class="section-heading"><div><p class="eyebrow">RANKING</p><h2>${e(t('rankingTitle'))}</h2></div></div>
    <div class="ranking-columns">
      <section>
        <h3>${e(t('rankingToday'))}</h3>
        ${dailyRows}
      </section>
      <section>
        <h3>${e(t('rankingBiggest'))}</h3>
        ${biggestRows}
      </section>
    </div>
  </section>`;
}

function home({ pages, queryText, category, dailyRanking = [], biggestSupports = [], lang = 'ja' }) {
  const t = makeT(lang);
  const allLabel = t('searchAll');
  const options = ['', ...CATEGORIES].map((value) => {
    const selected = (category || '') === value ? ' selected' : '';
    const label = value === '' ? allLabel : categoryLabel(value, lang);
    return `<option value="${e(value)}"${selected}>${e(label)}</option>`;
  }).join('');
  return `
  <section class="hero">
    <p class="eyebrow">${e(t('heroEyebrow'))}</p>
    <h1>${t('heroTitle')}</h1>
    <p class="lead">${e(t('heroLead'))}</p>
    <div class="hero-actions">
      <a class="button primary" href="/register">${e(t('heroCreate'))}</a>
      <a class="button secondary" href="#pages">${e(t('heroFind'))}</a>
    </div>
    <ul class="hero-points">
      <li>${e(t('heroPointOneOff'))}</li>
      <li>${e(t('heroPointAmount'))}</li>
      <li>${e(t('heroPointNoPromise'))}</li>
      <li>${e(t('heroPointNoThreshold'))}</li>
    </ul>
  </section>

  <section class="panel search-panel" id="pages">
    <div class="section-heading"><div><p class="eyebrow">FIND A PAGE</p><h2>${e(t('findTitle'))}</h2></div></div>
    <form class="search-form" method="get" action="/">
      <label>${e(t('searchKeyword'))}<input type="search" name="q" value="${e(queryText || '')}" placeholder="${e(t('searchPlaceholder'))}"></label>
      <label>${e(t('searchCategory'))}<select name="category">${options}</select></label>
      <button class="button primary" type="submit">${e(t('searchButton'))}</button>
    </form>
  </section>

  <section class="card-grid">
    ${pages.length ? pages.map((page) => creatorCard(page, lang)).join('') : `<div class="empty">${e(t('noPages'))}</div>`}
  </section>

  ${rankingSection(dailyRanking, biggestSupports, lang)}

  <section class="panel how-it-works">
    <h2>${e(t('howTitle'))}</h2>
    <ol>
      <li><strong>${e(t('how1Title'))}</strong><span>${e(t('how1Body'))}</span></li>
      <li><strong>${e(t('how2Title'))}</strong><span>${e(t('how2Body'))}</span></li>
      <li><strong>${e(t('how3Title'))}</strong><span>${e(t('how3Body'))}</span></li>
    </ol>
  </section>`;
}

function linkList(links) {
  if (!links.length) return '';
  return `<div class="sns-links">${links.map((link) => `<a href="${e(link.url)}" target="_blank" rel="noopener noreferrer">${e(link.service)}</a>`).join('')}</div>`;
}

function publicPage({ page, posts, recentSupports, supportMessages = [], user, isOwner: isOwnerOverride, csrfToken, paymentReady, paymentUnavailableReason, lang = 'ja' }) {
  const t = makeT(lang);
  const isOwner = typeof isOwnerOverride === 'boolean'
    ? isOwnerOverride
    : user && Number(user.id) === Number(page.user_id);
  const jpyNote = t('jpyNote') ? `<p class="fine-print">${e(t('jpyNote'))}</p>` : '';
  const supportPanel = isOwner
    ? `<div class="notice">${e(t('ownPageNotice'))}</div>`
    : paymentReady
      ? `<form class="support-form" method="post" action="/pages/${e(page.id)}/support">
          ${csrfField(csrfToken)}
          <label>${e(t('supportAmount'))}<input id="support-amount" name="amount" type="number" min="100" max="100000" step="1" required placeholder="${e(t('amountPlaceholder'))}"></label>
          <div class="quick-amounts" aria-label="${e(t('quickAmountsLabel'))}">
            ${[500, 1000, 3000, 5000, 10000].map((amount) => `<button type="button" data-amount="${amount}">¥${amount.toLocaleString(lang === 'en' ? 'en-US' : 'ja-JP')}</button>`).join('')}
          </div>
          <dl class="breakdown">
            <div><dt>${e(t('toCreator'))}</dt><dd id="creator-share">¥0</dd></div>
            <div><dt>${e(t('platformFee'))}</dt><dd id="platform-fee">¥0</dd></div>
            <div><dt>${e(t('stripeFee'))}</dt><dd id="stripe-fee">¥0</dd></div>
          </dl>
          <div class="support-confirm">
            <h3>${e(t('supportConfirmTitle'))}</h3>
            <p class="confirm-line">${e(t('supportConfirmTo'))}${lang === 'en' ? ': ' : '：'}<strong>${e(page.name)}</strong></p>
            <p class="confirm-amount">${e(t('supportConfirmAmount'))}${lang === 'en' ? ': ' : '：'}<strong id="confirm-amount-display">¥0</strong></p>
            <div id="confirm-checkbox-row" hidden>
              <label class="check"><input type="checkbox" id="confirm-amount-check" name="amountConfirmed" value="true"> ${e(t('confirmCheckedLabel'))}</label>
              <p class="fine-print">${e(t('confirmCheckboxNote'))}</p>
            </div>
            <div id="confirm-reentry-row" hidden>
              <label>${e(t('amountReentryLabel'))}<input id="amount-reentry" name="amountReentry" type="number" min="100" max="100000" step="1" inputmode="numeric" data-mismatch-message="${e(t('amountReentryMismatch'))}"></label>
              <p class="fine-print">${e(t('amountReentryNote'))}</p>
            </div>
          </div>
          <label>${e(t('nickname'))}<input name="supporterName" maxlength="30" autocomplete="name" placeholder="${e(t('nicknamePlaceholder'))}"></label>
          <label>${e(t('supportMessage'))}<textarea name="message" maxlength="200" rows="3" placeholder="${e(t('supportMessagePlaceholder'))}"></textarea></label>
          <label class="check"><input type="checkbox" name="showInRanking" value="true" checked> ${e(t('showInRanking'))}</label>
          <label class="check"><input type="checkbox" name="confirmedAdult" value="true" required> ${e(t('confirmAdult'))}</label>
          <p class="fine-print">${e(t('supportFinePrint'))}</p>
          ${jpyNote}
          <button class="button primary wide" type="submit">${e(t('supportProceed'))}</button>
        </form>`
      : `<div class="notice">${e(paymentUnavailableReason || t('paymentNotReadyDefault'))}</div>`;

  return `
  <article class="profile" style="--accent:${e(page.color)}">
    <header class="profile-header">
      <span class="category">${e(categoryLabel(page.category, lang))}</span>
      <h1>${e(page.name)}</h1>
      <p class="tagline large">${e(page.tagline)}</p>
      <p class="activity">${e(page.activity)}</p>
      ${linkList(page.links)}
    </header>
    <dl class="stats hero-stats">
      <div><dt>${e(t('supporters'))}</dt><dd>${num(page.supporter_count, lang)}</dd></div>
      <div><dt>${e(t('supportCountReceived'))}</dt><dd>${num(page.support_count, lang)}</dd></div>
      <div><dt>${e(t('totalReceived'))}</dt><dd>${formatYen(page.total_received, lang)}</dd></div>
    </dl>
    <div class="profile-columns">
      <section class="panel">
        <h2>${e(t('bio'))}</h2>
        <p class="preserve-lines">${e(page.bio)}</p>
        <h2>${e(t('updates'))}</h2>
        ${posts.length ? posts.map((post) => `<article class="post"><time>${e(formatDate(post.created_at, lang))}</time><p>${e(post.body)}</p></article>`).join('') : `<p class="muted">${e(t('noUpdates'))}</p>`}
      </section>
      <aside class="panel support-panel">
        <h2>${e(t('supportHeading'))}</h2>
        ${supportPanel}
      </aside>
    </div>
    ${supportMessages.length ? `<section class="panel">
      <h2>${e(t('supportMessages'))}</h2>
      <ul class="support-list">${supportMessages.map((support) => `<li><div><strong>${e(support.supporter_name || t('anonymous'))}</strong> <span class="support-amount">${formatYen(support.amount, lang)}</span><time>${e(formatDateOnly(support.confirmed_at || support.created_at, lang))}</time></div><p>${e(support.message)}</p></li>`).join('')}</ul>
    </section>` : ''}
    <section class="panel">
      <h2>${e(t('recentSupports'))}</h2>
      ${recentSupports.length ? `<ul class="support-list">${recentSupports.map((support) => `<li><div><strong>${e(support.supporter_name || t('anonymousSupporter'))}</strong><time>${e(formatDate(support.confirmed_at || support.created_at, lang))}</time></div>${support.message ? `<p>${e(support.message)}</p>` : ''}</li>`).join('')}</ul>` : `<p class="muted">${e(t('noSupportRecords'))}</p>`}
    </section>
  </article>`;
}

function authPage({ kind, csrfToken, values = {}, lang = 'ja' }) {
  const t = makeT(lang);
  const isRegister = kind === 'register';
  const agreeLine = lang === 'en'
    ? `${e(t('agreeTermsPrefix'))}<a href="/terms" target="_blank" rel="noopener">${e(t('linkTerms'))}</a> and <a href="/privacy" target="_blank" rel="noopener">${e(t('linkPrivacy'))}</a>`
    : `<a href="/terms" target="_blank" rel="noopener">${e(t('linkTerms'))}</a>と<a href="/privacy" target="_blank" rel="noopener">${e(t('linkPrivacy'))}</a>${e(t('agreeTerms'))}`;
  return `<section class="form-shell">
    <p class="eyebrow">${isRegister ? e(t('registerEyebrow')) : e(t('loginEyebrow'))}</p>
    <h1>${isRegister ? e(t('registerTitle')) : e(t('loginTitle'))}</h1>
    <p class="muted">${e(t('authNote'))}</p>
    <form method="post" action="${isRegister ? '/register' : '/login'}" class="stack-form">
      ${csrfField(csrfToken)}
      ${isRegister ? `<label>${e(t('displayName'))}<input name="displayName" maxlength="40" required value="${e(values.displayName || '')}"></label>` : ''}
      <label>${e(t('email'))}<input name="email" type="email" maxlength="254" required autocomplete="email" value="${e(values.email || '')}"></label>
      <label>${e(t('password'))}<input name="password" type="password" minlength="8" maxlength="128" required autocomplete="${isRegister ? 'new-password' : 'current-password'}"></label>
      ${isRegister ? `
        <label class="check"><input type="checkbox" name="agreedToTerms" value="true" required> ${agreeLine}</label>
        <label class="check"><input type="checkbox" name="confirmedAdult" value="true" required> ${e(t('confirmAdult'))}</label>` : ''}
      <button class="button primary wide" type="submit">${isRegister ? e(t('registerButton')) : e(t('loginButton'))}</button>
    </form>
    <p>${isRegister ? `${e(t('toLogin'))} <a href="/login">${e(t('loginTitle'))}</a>` : `${e(t('toRegister'))} <a href="/register">${e(t('registerLinkText'))}</a>`}</p>
  </section>`;
}

function pageForm({ csrfToken, page = null, values = {}, lang = 'ja' }) {
  const t = makeT(lang);
  const source = { ...(page || {}), ...values };
  const linksByKey = {};
  for (const link of source.links || []) linksByKey[link.key] = link.url;
  if (values.links) for (const link of values.links) linksByKey[link.key] = link.url;
  const categoryOptions = CATEGORIES.map((category) => `<option value="${e(category)}"${source.category === category ? ' selected' : ''}>${e(categoryLabel(category, lang))}</option>`).join('');
  return `<section class="form-shell wide-form">
    <p class="eyebrow">${page ? e(t('editPageEyebrow')) : e(t('newPageEyebrow'))}</p>
    <h1>${page ? e(t('editPageTitle')) : e(t('newPageTitle'))}</h1>
    <p class="muted">${e(t('pageFormNote'))}</p>
    <form method="post" action="${page ? `/pages/${page.id}/edit` : '/pages'}" class="stack-form">
      ${csrfField(csrfToken)}
      <label>${e(t('pageName'))}<input name="name" maxlength="40" required value="${e(source.name || '')}"></label>
      <label>${e(t('pageTagline'))}<input name="tagline" maxlength="60" required value="${e(source.tagline || '')}" placeholder="${e(t('pageTaglinePlaceholder'))}"></label>
      <label>${e(t('pageActivity'))}<input name="activity" maxlength="80" required value="${e(source.activity || '')}"></label>
      <label>${e(t('pageCategory'))}<select name="category" required>${categoryOptions}</select></label>
      <label>${e(t('pageBio'))}<textarea name="bio" maxlength="600" rows="7" required>${e(source.bio || '')}</textarea></label>
      <label>${e(t('pageColor'))}<input name="color" type="color" value="${e(source.color || '#0f766e')}"></label>
      <fieldset><legend>${e(t('snsLinks'))}</legend>
        ${SNS_SERVICES.map((service) => `<label>${e(service.label)} URL<input name="link_${e(service.key)}" type="url" maxlength="500" placeholder="https://" value="${e(linksByKey[service.key] || '')}"></label>`).join('')}
      </fieldset>
      <button class="button primary wide" type="submit">${page ? e(t('saveButton')) : e(t('createPageButton'))}</button>
    </form>
    ${page ? `<div class="danger-zone">
      <h2>${e(t('deleteZoneTitle'))}</h2>
      <p class="muted">${e(t('deleteZoneBody'))}</p>
      <a class="button danger wide" href="/pages/${page.id}/delete">${e(t('deleteZoneButton'))}</a>
    </div>` : ''}
  </section>`;
}

function pageDeleteConfirm({ csrfToken, page, lang = 'ja' }) {
  const t = makeT(lang);
  const body = lang === 'en'
    ? `“${e(page.name)}”${e(t('deleteBodySuffix'))}`
    : `「${e(page.name)}」${e(t('deleteBodySuffix'))}`;
  return `<section class="form-shell">
    <p class="eyebrow">${e(t('deleteEyebrow'))}</p>
    <h1>${e(t('deleteTitle'))}</h1>
    <p>${body}</p>
    <p class="muted">${e(t('deleteNote'))}</p>
    <form method="post" action="/pages/${page.id}/delete" class="stack-form">
      ${csrfField(csrfToken)}
      <button class="button danger wide" type="submit">${e(t('deleteButton'))}</button>
    </form>
    <p><a href="/pages/${page.id}/edit">${e(t('backToEdit'))}</a></p>
  </section>`;
}

function statusLabel(support, lang = 'ja') {
  const t = makeT(lang);
  if (support.status === 'pending') return t('statusPending');
  if (support.status === 'failed') return t('statusFailed');
  if (support.status === 'cancelled') return t('statusCancelled');
  if (support.status === 'refunded') return t('statusRefunded');
  return supportAvailability(support) === 'available' ? t('statusAvailable') : t('statusHolding');
}

function dashboard({ user, pages, supports, totals, csrfToken, lang = 'ja' }) {
  const t = makeT(lang);
  const connectReady = user.stripe_charges_enabled && user.stripe_payouts_enabled;
  const connectPanel = connectReady
    ? `<p class="success-text">${e(t('connectReady'))}</p>
       <form method="post" action="/connect/dashboard">${csrfField(csrfToken)}<button class="button secondary" type="submit">${e(t('connectOpenDashboard'))}</button></form>`
    : `<p>${e(t('connectIntro'))}</p>
       <form method="post" action="/connect/onboard">${csrfField(csrfToken)}<button class="button primary" type="submit">${user.stripe_account_id ? e(t('connectContinue')) : e(t('connectStart'))}</button></form>`;

  return `<section class="dashboard">
    <div class="dashboard-heading">
      <div><p class="eyebrow">MY PAGE</p><h1>${e(user.display_name)}${e(t('myPageSuffix'))}</h1><p class="muted">${e(user.email)}</p></div>
      <div class="heading-actions"><a class="button primary" href="/pages/new">${e(t('newPageButton'))}</a><form method="post" action="/logout">${csrfField(csrfToken)}<button class="button ghost" type="submit">${e(t('logout'))}</button></form></div>
    </div>

    <section class="panel connect-panel"><h2>${e(t('connectHeading'))}</h2>${connectPanel}</section>

    <dl class="stats dashboard-stats">
      <div><dt>${e(t('totalReceived'))}</dt><dd>${formatYen(totals.total_received, lang)}</dd></div>
      <div><dt>${e(t('yourShare'))}</dt><dd>${formatYen(totals.total_creator_amount, lang)}</dd></div>
      <div><dt>${e(t('holding'))}</dt><dd>${formatYen(totals.holding_amount, lang)}</dd></div>
      <div><dt>${e(t('available'))}</dt><dd>${formatYen(totals.available_amount, lang)}</dd></div>
    </dl>
    <p class="muted">${e(t('payoutNote'))}</p>

    <section>
      <h2>${e(t('myPages'))}</h2>
      <div class="card-grid">
      ${pages.length ? pages.map((page) => `<article class="creator-card" style="--accent:${e(page.color)}">
        <span class="category">${e(categoryLabel(page.category, lang))}</span><h3><a href="/pages/${e(page.id)}">${e(page.name)}</a></h3>
        <p>${e(page.tagline)}</p>
        <dl class="stats compact"><div><dt>${e(t('supporters'))}</dt><dd>${page.supporter_count}</dd></div><div><dt>${e(t('countLabel'))}</dt><dd>${page.support_count}</dd></div><div><dt>${e(t('totalReceived'))}</dt><dd>${formatYen(page.total_received, lang)}</dd></dl>
        <div class="card-actions"><a href="/pages/${e(page.id)}">${e(t('publicPage'))}</a><a href="/pages/${e(page.id)}/edit">${e(t('edit'))}</a></div>
        <form method="post" action="/pages/${e(page.id)}/posts" class="post-form">${csrfField(csrfToken)}<label>${e(t('writeUpdate'))}<textarea name="body" maxlength="280" rows="2" required placeholder="${e(t('writeUpdatePlaceholder'))}"></textarea></label><button class="button secondary" type="submit">${e(t('postButton'))}</button></form>
      </article>`).join('') : `<div class="empty">${e(t('noOwnPages'))}</div>`}
      </div>
    </section>

    <section class="panel">
      <h2>${e(t('receivedSupports'))}</h2>
      ${supports.length ? `<div class="table-wrap"><table><thead><tr><th>${e(t('thDate'))}</th><th>${e(t('thPage'))}</th><th>${e(t('thSupporter'))}</th><th>${e(t('thAmount'))}</th><th>${e(t('thFee'))}</th><th>${e(t('thShare'))}</th><th>${e(t('thStatus'))}</th><th>${e(t('thAvailableDate'))}</th></tr></thead><tbody>
        ${supports.map((support) => `<tr><td>${e(formatDate(support.created_at, lang))}</td><td>${e(support.page_name)}</td><td>${e(support.supporter_name || t('anonymousSupporter'))}</td><td>${formatYen(support.amount, lang)}</td><td>${formatYen(support.fee_amount, lang)}</td><td>${formatYen(support.creator_amount, lang)}</td><td><span class="status">${e(statusLabel(support, lang))}</span></td><td>${support.available_at ? e(formatDate(support.available_at, lang)) : '-'}</td></tr>`).join('')}
      </tbody></table></div>` : `<p class="muted">${e(t('noSupportsYet'))}</p>`}
    </section>
  </section>`;
}

function reportForm({ csrfToken, supportId = '', pageId = '', lang = 'ja' }) {
  const t = makeT(lang);
  return `<section class="form-shell wide-form">
    <p class="eyebrow">${e(t('reportEyebrow'))}</p>
    <h1>${e(t('reportTitle'))}</h1>
    <p class="muted">${e(t('reportNote'))}</p>
    <p class="notice">${e(t('reportMistakeNote'))}</p>
    <form method="post" action="/reports" class="stack-form">
      ${csrfField(csrfToken)}
      <label>${e(t('reportCategory'))}<select name="category" required>${REPORT_CATEGORIES.map((category) => `<option value="${e(category)}">${e(reportCategoryLabel(category, lang))}</option>`).join('')}</select></label>
      <div class="two-col">
        <label>${e(t('reportSupportId'))}<input name="supportId" type="number" min="1" step="1" value="${e(supportId)}" placeholder="${e(t('reportSupportIdPlaceholder'))}"></label>
        <label>${e(t('reportPageId'))}<input name="pageId" type="number" min="1" step="1" value="${e(pageId)}"></label>
      </div>
      <label>${e(t('reportTargetInfo'))}<textarea name="targetInfo" maxlength="300" rows="3" required placeholder="${e(t('reportTargetInfoPlaceholder'))}"></textarea></label>
      <label>${e(t('reportName'))}<input name="reporterName" maxlength="40"></label>
      <label>${e(t('reportContact'))}<input name="contact" maxlength="120" placeholder="${e(t('reportContactPlaceholder'))}"></label>
      <label>${e(t('reportBody'))}<textarea name="body" maxlength="1000" rows="6" required></textarea></label>
      <button class="button primary wide" type="submit">${e(t('reportSubmit'))}</button>
    </form>
  </section>`;
}

function mockCheckout({ support, page, token, csrfToken, lang = 'ja' }) {
  const t = makeT(lang);
  const intro = lang === 'en'
    ? `${e(t('mockWillSupport'))} <strong>${formatYen(support.amount, lang)}</strong> to ${e(page.name)}.`
    : `${e(page.name)}${e(t('mockToSuffix'))} <strong>${formatYen(support.amount, lang)}</strong> ${e(t('mockWillSupport'))}`;
  return `<section class="form-shell checkout">
    <p class="eyebrow">${e(t('mockEyebrow'))}</p>
    <h1>${e(t('mockTitle'))}</h1>
    <p>${intro}</p>
    <dl class="breakdown">
      <div><dt>${e(t('toCreator'))}</dt><dd>${formatYen(support.creator_amount, lang)}</dd></div>
      <div><dt>${e(t('platformFee'))}</dt><dd>${formatYen(support.fee_amount, lang)}</dd></div>
      ${(support.amount - support.fee_amount - support.creator_amount) > 0 ? `<div><dt>${e(t('stripeFee'))}</dt><dd>${formatYen(support.amount - support.fee_amount - support.creator_amount, lang)}</dd></div>` : ''}
    </dl>
    <p class="notice">${e(t('mockNotice'))}</p>
    <form method="post" action="/mock-checkout/${e(support.id)}/complete">
      ${csrfField(csrfToken)}<input type="hidden" name="token" value="${e(token)}">
      <button class="button primary wide" type="submit">${e(t('mockComplete'))}</button>
    </form>
    <form method="post" action="/mock-checkout/${e(support.id)}/cancel" class="spaced">
      ${csrfField(csrfToken)}<input type="hidden" name="token" value="${e(token)}">
      <button class="button ghost wide" type="submit">${e(t('mockCancel'))}</button>
    </form>
  </section>`;
}

function supportStatus({ support, page, lang = 'ja' }) {
  const t = makeT(lang);
  const heading = support.status === 'confirmed'
    ? t('statusConfirmedH')
    : support.status === 'cancelled'
      ? t('statusCancelledH')
      : support.status === 'failed'
        ? t('statusFailedH')
        : t('statusPendingH');
  const detail = support.status === 'confirmed'
    ? `${t('statusConfirmedDetailPrefix')}${e(formatDate(support.available_at, lang))}${t('statusConfirmedDetailSuffix')}`
    : support.status === 'pending'
      ? t('statusPendingDetail')
      : t('statusOtherDetail');
  const intro = lang === 'en'
    ? `${e(t('toLabel'))} ${e(page.name)}: <strong>${formatYen(support.amount, lang)}</strong>`
    : `${e(page.name)}${e(t('toLabel'))} <strong>${formatYen(support.amount, lang)}</strong>`;
  return `<section class="form-shell status-page">
    <p class="eyebrow">SUPPORT #${e(support.id)}</p>
    <h1>${e(heading)}</h1>
    <p>${intro}</p>
    <dl class="breakdown">
      <div><dt>${e(t('toCreator'))}</dt><dd>${formatYen(support.creator_amount, lang)}</dd></div>
      <div><dt>${e(t('platformFee'))}</dt><dd>${formatYen(support.fee_amount, lang)}</dd></div>
      ${(support.amount - support.fee_amount - support.creator_amount) > 0 ? `<div><dt>${e(t('stripeFee'))}</dt><dd>${formatYen(support.amount - support.fee_amount - support.creator_amount, lang)}</dd></div>` : ''}
      <div><dt>${e(t('thStatusLabel'))}</dt><dd>${e(statusLabel(support, lang))}</dd></div>
    </dl>
    <p>${e(detail)}</p>
    <p class="muted">${e(t('supportIdNotePrefix'))}${e(support.id)}${e(t('supportIdNoteSuffix'))}</p>
    <a class="button primary wide" href="/pages/${e(page.id)}">${e(t('backToPage'))}</a>
  </section>`;
}

function reportStatusBadge(report, lang = 'ja') {
  const t = makeT(lang);
  const done = report.status === 'done';
  return `<span class="status${done ? '' : ' status-open'}">${e(done ? t('adminStatusDone') : t('adminStatusOpen'))}</span>`;
}

function adminNav(lang = 'ja') {
  const t = makeT(lang);
  return `<nav class="admin-nav">
    <a href="/admin">${e(t('adminTitle'))}</a>
    <a href="/admin/reports">${e(t('adminReports'))}</a>
    <a href="/admin/pages">${e(t('adminPages'))}</a>
  </nav>`;
}

function adminDashboard({ stats, recentSupports, recentPayouts = [], disputes = [], csrfToken = '', payoutRun = null, lang = 'ja' }) {
  const t = makeT(lang);
  return `<section class="dashboard">
    <p class="eyebrow">${e(t('adminEyebrow'))}</p>
    <h1>${e(t('adminTitle'))}</h1>
    ${adminNav(lang)}
    <dl class="stats dashboard-stats">
      <div><dt>${e(t('adminStatPages'))}</dt><dd>${num(stats.page_count, lang)}</dd></div>
      <div><dt>${e(t('adminStatUsers'))}</dt><dd>${num(stats.user_count, lang)}</dd></div>
      <div><dt>${e(t('adminStatSupports'))}</dt><dd>${num(stats.support_count, lang)}</dd></div>
      <div><dt>${e(t('adminStatTotal'))}</dt><dd>${formatYen(stats.total_amount, lang)}</dd></div>
      <div><dt>${e(t('adminStatOpenReports'))}</dt><dd>${num(stats.open_report_count, lang)}</dd></div>
    </dl>
    <section class="panel">
      <h2>${e(t('adminPayoutTitle'))}</h2>
      <p class="muted">${e(t('adminPayoutNote'))}</p>
      ${payoutRun ? `<p class="notice">${e(t('adminPayoutRunDone'))} ${payoutRun.paidCount} / ${formatYen(payoutRun.paidTotal, lang)}</p>` : ''}
      <form method="post" action="/admin/payouts/run">${csrfField(csrfToken)}<button class="button primary" type="submit">${e(t('adminPayoutRunButton'))}</button></form>
      ${recentPayouts.length ? `<div class="table-wrap"><table><thead><tr><th>${e(t('thDate'))}</th><th>${e(t('adminPayoutThUser'))}</th><th>${e(t('thAmount'))}</th></tr></thead><tbody>
        ${recentPayouts.map((p) => `<tr><td>${e(formatDate(p.created_at, lang))}</td><td>${e(p.display_name || p.email || '')}</td><td>${formatYen(p.amount, lang)}</td></tr>`).join('')}
      </tbody></table></div>` : `<p class="muted">${e(t('adminPayoutEmpty'))}</p>`}
    </section>
    ${disputes.length ? `<section class="panel">
      <h2>${e(t('adminDisputesTitle'))}</h2>
      <div class="table-wrap"><table><thead><tr><th>${e(t('thDate'))}</th><th>${e(t('adminThSupport'))}</th><th>${e(t('thAmount'))}</th><th>${e(t('thStatus'))}</th></tr></thead><tbody>
        ${disputes.map((dispute) => `<tr><td>${e(formatDate(dispute.created_at, lang))}</td><td>${dispute.support_id ? `#${e(dispute.support_id)}` : '-'}</td><td>${formatYen(dispute.amount, lang)}</td><td>${e(dispute.status)}</td></tr>`).join('')}
      </tbody></table></div>
    </section>` : ''}
    <section class="panel">
      <h2>${e(t('adminRecentSupports'))}</h2>
      ${recentSupports.length ? `<div class="table-wrap"><table><thead><tr><th>${e(t('thDate'))}</th><th>${e(t('thPage'))}</th><th>${e(t('thSupporter'))}</th><th>${e(t('thAmount'))}</th><th>${e(t('thStatus'))}</th></tr></thead><tbody>
        ${recentSupports.map((support) => `<tr><td>${e(formatDate(support.created_at, lang))}</td><td><a href="/pages/${e(support.page_id)}">${e(support.page_name)}</a></td><td>${e(support.supporter_name || t('anonymousSupporter'))}</td><td>${formatYen(support.amount, lang)}</td><td><span class="status">${e(statusLabel(support, lang))}</span></td></tr>`).join('')}
      </tbody></table></div>` : `<p class="muted">${e(t('adminNoSupports'))}</p>`}
    </section>
  </section>`;
}

function adminReports({ reports, category = '', lang = 'ja' }) {
  const t = makeT(lang);
  const options = ['', ...REPORT_CATEGORIES].map((value) => {
    const selected = (category || '') === value ? ' selected' : '';
    const label = value === '' ? t('adminReportsAll') : reportCategoryLabel(value, lang);
    return `<option value="${e(value)}"${selected}>${e(label)}</option>`;
  }).join('');
  return `<section class="dashboard">
    <p class="eyebrow">${e(t('adminEyebrow'))}</p>
    <h1>${e(t('adminReports'))}</h1>
    ${adminNav(lang)}
    <form class="search-form admin-filter" method="get" action="/admin/reports">
      <label>${e(t('adminThCategory'))}<select name="category">${options}</select></label>
      <button class="button primary" type="submit">${e(t('adminFilter'))}</button>
    </form>
    ${reports.length ? `<div class="table-wrap"><table><thead><tr><th>${e(t('adminThId'))}</th><th>${e(t('adminThCreated'))}</th><th>${e(t('adminThCategory'))}</th><th>${e(t('adminThTarget'))}</th><th>${e(t('adminThContact'))}</th><th>${e(t('adminThStatus'))}</th><th></th></tr></thead><tbody>
      ${reports.map((report) => `<tr><td>${e(report.id)}</td><td>${e(formatDate(report.created_at, lang))}</td><td>${e(reportCategoryLabel(report.category, lang))}</td><td>${e(report.target_info)}</td><td>${e(report.contact || '-')}</td><td>${reportStatusBadge(report, lang)}</td><td><a href="/admin/reports/${e(report.id)}">${e(t('adminViewDetail'))}</a></td></tr>`).join('')}
    </tbody></table></div>` : `<p class="muted">${e(t('adminNoReports'))}</p>`}
  </section>`;
}

function adminReportDetail({ report, support = null, csrfToken, lang = 'ja' }) {
  const t = makeT(lang);
  const done = report.status === 'done';
  return `<section class="dashboard">
    <p class="eyebrow">${e(t('adminEyebrow'))}</p>
    <h1>${e(t('adminReportDetail'))} #${e(report.id)}</h1>
    ${adminNav(lang)}
    <section class="panel">
      <dl class="stats compact">
        <div><dt>${e(t('adminThCategory'))}</dt><dd>${e(reportCategoryLabel(report.category, lang))}</dd></div>
        <div><dt>${e(t('adminThStatus'))}</dt><dd>${reportStatusBadge(report, lang)}</dd></div>
        <div><dt>${e(t('adminThCreated'))}</dt><dd>${e(formatDate(report.created_at, lang))}</dd></div>
      </dl>
      <dl class="admin-detail">
        <dt>${e(t('adminThTarget'))}</dt><dd class="preserve-lines">${e(report.target_info)}</dd>
        <dt>${e(t('adminThReporter'))}</dt><dd>${e(report.reporter_name || '-')}</dd>
        <dt>${e(t('adminThContact'))}</dt><dd>${e(report.contact || '-')}</dd>
        ${report.page_id ? `<dt>${e(t('adminThPage'))}</dt><dd><a href="/pages/${e(report.page_id)}">PAGE ${e(report.page_id)}</a></dd>` : ''}
        ${report.support_id ? `<dt>${e(t('adminThSupport'))}</dt><dd>#${e(report.support_id)}</dd>` : ''}
        <dt>${e(t('adminThBody'))}</dt><dd class="preserve-lines">${e(report.body)}</dd>
      </dl>
      ${support && support.payment_mode === 'stripe' && support.status === 'confirmed' ? `<form method="post" action="/admin/supports/${e(support.id)}/refund" class="spaced">
        ${csrfField(csrfToken)}
        <h3>${e(t('adminRefundTitle'))}</h3>
        <p class="muted">${e(t('adminRefundNote'))}</p>
        <label>${e(t('adminRefundAmount'))}<input type="number" name="amount" min="1" max="${e(support.amount)}" value="${Math.floor(support.amount * 0.964)}"></label>
        <label><input type="checkbox" name="full_refund" value="1"> ${e(t('adminFullRefund'))}</label>
        <button class="button danger" type="submit">${e(t('adminRefundSubmit'))}</button>
      </form>` : ''}
      <form method="post" action="/admin/reports/${e(report.id)}/status" class="spaced">
        ${csrfField(csrfToken)}
        <input type="hidden" name="status" value="${done ? 'open' : 'done'}">
        <button class="button ${done ? 'secondary' : 'primary'}" type="submit">${e(done ? t('adminMarkOpen') : t('adminMarkDone'))}</button>
      </form>
    </section>
    <p><a href="/admin/reports">${e(t('adminBackToList'))}</a></p>
  </section>`;
}

function adminPages({ pages, lang = 'ja' }) {
  const t = makeT(lang);
  return `<section class="dashboard">
    <p class="eyebrow">${e(t('adminEyebrow'))}</p>
    <h1>${e(t('adminPages'))}</h1>
    ${adminNav(lang)}
    ${pages.length ? `<div class="table-wrap"><table><thead><tr><th>${e(t('adminThId'))}</th><th>${e(t('adminThPageName'))}</th><th>${e(t('adminThCreator'))}</th><th>${e(t('adminThCreated'))}</th><th>${e(t('supportCount'))}</th><th>${e(t('adminThSupportTotal'))}</th><th></th></tr></thead><tbody>
      ${pages.map((page) => `<tr><td>${e(page.id)}</td><td><a href="/pages/${e(page.id)}">${e(page.name)}</a></td><td>${e(page.creator_name)}<br><span class="muted">${e(page.creator_email)}</span></td><td>${e(formatDate(page.created_at, lang))}</td><td>${num(page.support_count, lang)}</td><td>${formatYen(page.total_received, lang)}</td><td><a class="text-link danger-link" href="/admin/pages/${e(page.id)}/delete">${e(t('adminDeletePage'))}</a></td></tr>`).join('')}
    </tbody></table></div>` : `<p class="muted">${e(t('noPages'))}</p>`}
  </section>`;
}

function adminPageDeleteConfirm({ csrfToken, page, lang = 'ja' }) {
  const t = makeT(lang);
  const body = lang === 'en'
    ? `“${e(page.name)}”${e(t('adminDeletePageBodySuffix'))}`
    : `「${e(page.name)}」${e(t('adminDeletePageBodySuffix'))}`;
  return `<section class="form-shell">
    <p class="eyebrow">${e(t('adminEyebrow'))}</p>
    <h1>${e(t('adminDeletePageTitle'))}</h1>
    <p>${body}</p>
    <p class="muted">${e(t('deleteNote'))}</p>
    <form method="post" action="/admin/pages/${e(page.id)}/delete" class="stack-form">
      ${csrfField(csrfToken)}
      <button class="button danger wide" type="submit">${e(t('deleteButton'))}</button>
    </form>
    <p><a href="/admin/pages">${e(t('adminBackToList'))}</a></p>
  </section>`;
}

function legalPage({ html }) {
  return `<article class="legal panel">${html}</article>`;
}

function simplePage({ heading, body, href = '/', linkText, lang = 'ja' }) {
  const t = makeT(lang);
  return `<section class="form-shell status-page"><h1>${e(heading)}</h1><p>${e(body)}</p><a class="button primary wide" href="${e(href)}">${e(linkText || t('backToTop'))}</a></section>`;
}

module.exports = {
  layout,
  home,
  publicPage,
  authPage,
  pageForm,
  pageDeleteConfirm,
  dashboard,
  reportForm,
  mockCheckout,
  supportStatus,
  legalPage,
  simplePage,
  statusLabel,
  adminDashboard,
  adminReports,
  adminReportDetail,
  adminPages,
  adminPageDeleteConfirm,
};
