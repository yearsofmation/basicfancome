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

function csrfField(token) {
  return `<input type="hidden" name="_csrf" value="${e(token)}">`;
}

function modeBadge(paymentMode, stripeKeyMode) {
  if (paymentMode === 'mock') return '<span class="mode-badge">モック決済</span>';
  if (stripeKeyMode === 'test') return '<span class="mode-badge test">Stripeテストモード</span>';
  return '<span class="mode-badge live">Stripe本番モード</span>';
}

function sponsorSection() {
  if (!SPONSORS.length) {
    return '<div class="sponsor-slot">スポンサー枠<br><span>掲載についてはお問い合わせください。</span></div>';
  }
  const items = SPONSORS.map((sponsor) => `
        <div class="sponsor-slot">
          <span class="pr-label">PR</span>
          <a class="sponsor-name" href="${e(sponsor.url)}" target="_blank" rel="noopener sponsored">${e(sponsor.name)}</a>
          <span class="sponsor-text">${e(sponsor.text)}</span>
        </div>`).join('');
  return `<div class="sponsor-list">${items}</div>`;
}

function layout({ title, user, csrfToken, flash, paymentMode, stripeKeyMode, content }) {
  const flashHtml = flash ? `<div class="flash ${e(flash.type || 'info')}">${e(flash.message)}</div>` : '';
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(title)} | ベーシックファンカム</title>
  <meta name="description" content="金額は支援者が決める、一回だけの投げ銭プラットフォーム。">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">
      <img src="/icon.svg" alt="" width="42" height="42">
      <span>ベーシックファンカム</span>
    </a>
    <nav>
      <a href="/">ページを探す</a>
      <a href="/report">トラブル報告</a>
      ${user ? '<a href="/dashboard">マイページ</a>' : '<a href="/login">ログイン</a><a class="nav-cta" href="/register">ページを作る</a>'}
    </nav>
  </header>
  <div class="mode-row">${modeBadge(paymentMode, stripeKeyMode)}</div>
  <main>${flashHtml}${content}</main>
  <footer class="site-footer">
    <div class="footer-grid">
      <section>
        <h2>運営について</h2>
        <p><strong>国がやらないなら、みんなでやろう。</strong></p>
        <p>ベーシックファンカムは、金額を支援者が決める一回だけの支援の場です。運営は決済事業者を通じて手数料15%を受け取ります。</p>
      </section>
      <section>
        <h2>スポンサー</h2>
        ${sponsorSection()}
      </section>
      <section>
        <h2>規約・表記</h2>
        <p class="footer-links">
          <a href="/terms">利用規約</a>
          <a href="/privacy">プライバシーポリシー</a>
          <a href="/tokushoho">特定商取引法に基づく表記</a>
          <a href="/report">トラブル報告フォーム</a>
        </p>
      </section>
    </div>
    <p class="copyright">© ベーシックファンカム</p>
  </footer>
</body>
</html>`;
}

function creatorCard(page) {
  return `<article class="creator-card" style="--accent:${e(page.color)}">
    <div class="card-topline"><span class="category">${e(page.category)}</span><span class="card-id">PAGE ${e(page.id)}</span></div>
    <h3><a href="/pages/${e(page.id)}">${e(page.name)}</a></h3>
    <p class="tagline">${e(page.tagline)}</p>
    <p class="activity">${e(page.activity)}</p>
    <dl class="stats compact">
      <div><dt>支援者数</dt><dd>${Number(page.supporter_count || 0).toLocaleString('ja-JP')}</dd></div>
      <div><dt>支援回数</dt><dd>${Number(page.support_count || 0).toLocaleString('ja-JP')}</dd></div>
      <div><dt>支援総額</dt><dd>${formatYen(page.total_received)}</dd></div>
    </dl>
    <a class="text-link" href="/pages/${e(page.id)}">ページを見る →</a>
  </article>`;
}

function rankingSection(dailyRanking, biggestSupports) {
  const dailyRows = dailyRanking.length
    ? `<ol class="ranking-list">${dailyRanking.map((row, index) => `<li><span class="rank">${index + 1}</span><span class="rank-name">${e(row.display_name)}</span><span class="rank-amount">${formatYen(row.total_amount)}</span></li>`).join('')}</ol>`
    : '<p class="muted">まだ今日の投げ銭はありません</p>';
  const biggestRows = biggestSupports.length
    ? `<ol class="ranking-list">${biggestSupports.map((row, index) => `<li><span class="rank">${index + 1}</span><span class="rank-name">${e(row.supporter_name || '匿名')}</span><span class="rank-amount">${formatYen(row.amount)}</span><span class="rank-meta">→ <a href="/pages/${e(row.page_id)}">${e(row.page_name)}</a>（${e(formatDateOnly(row.confirmed_at))}）</span></li>`).join('')}</ol>`
    : '<p class="muted">まだ記録がありません</p>';
  return `
  <section class="panel rankings">
    <div class="section-heading"><div><p class="eyebrow">RANKING</p><h2>投げ銭ランキング</h2></div></div>
    <div class="ranking-columns">
      <section>
        <h3>今日のランキング</h3>
        ${dailyRows}
      </section>
      <section>
        <h3>過去最高額ランキング</h3>
        ${biggestRows}
      </section>
    </div>
  </section>`;
}

function home({ pages, queryText, category, dailyRanking = [], biggestSupports = [] }) {
  const options = ['すべて', ...CATEGORIES].map((item) => {
    const value = item === 'すべて' ? '' : item;
    const selected = (category || '') === value ? ' selected' : '';
    return `<option value="${e(value)}"${selected}>${e(item)}</option>`;
  }).join('');
  return `
  <section class="hero">
    <p class="eyebrow">BASIC FANCOME</p>
    <h1>ファンが1人でもいれば、<br>ここで収益化できる。</h1>
    <p class="lead">ベーシックインカムならぬ、ベーシックファンカム。金額は受ける人が決めません。応援したい人が、その場で決めます。</p>
    <div class="hero-actions">
      <a class="button primary" href="/register">自分のページを作る</a>
      <a class="button secondary" href="#pages">ページを探す</a>
    </div>
    <ul class="hero-points">
      <li>一回だけの支援だけ</li>
      <li>金額は ¥100〜¥1,000,000</li>
      <li>対価は約束しません</li>
      <li>収益化の条件はありません</li>
    </ul>
  </section>

  <section class="panel search-panel" id="pages">
    <div class="section-heading"><div><p class="eyebrow">FIND A PAGE</p><h2>応援するページを探す</h2></div></div>
    <form class="search-form" method="get" action="/">
      <label>キーワード<input type="search" name="q" value="${e(queryText || '')}" placeholder="名前、活動、ことばで探す"></label>
      <label>カテゴリ<select name="category">${options}</select></label>
      <button class="button primary" type="submit">探す</button>
    </form>
  </section>

  <section class="card-grid">
    ${pages.length ? pages.map(creatorCard).join('') : '<div class="empty">まだ条件に合うページがありません。</div>'}
  </section>

  ${rankingSection(dailyRanking, biggestSupports)}

  <section class="panel how-it-works">
    <h2>支援の流れ</h2>
    <ol>
      <li><strong>金額を決める</strong><span>受ける人は価格を設定しません。</span></li>
      <li><strong>カードで送る</strong><span>会員登録なしで支払えます。手数料15%を差し引いた85%が受ける人へ渡ります。</span></li>
      <li><strong>記録が残る</strong><span>感謝、支援の記録、任意の近況が返ってくることがありますが、どれも約束ではありません。</span></li>
    </ol>
  </section>`;
}

function linkList(links) {
  if (!links.length) return '';
  return `<div class="sns-links">${links.map((link) => `<a href="${e(link.url)}" target="_blank" rel="noopener noreferrer">${e(link.service)}</a>`).join('')}</div>`;
}

function publicPage({ page, posts, recentSupports, supportMessages = [], user, isOwner: isOwnerOverride, csrfToken, paymentReady, paymentUnavailableReason }) {
  const isOwner = typeof isOwnerOverride === 'boolean'
    ? isOwnerOverride
    : user && Number(user.id) === Number(page.user_id);
  const supportPanel = isOwner
    ? '<div class="notice">これは自分のページです。自分のページへ支援することはできません。</div>'
    : paymentReady
      ? `<form class="support-form" method="post" action="/pages/${e(page.id)}/support">
          ${csrfField(csrfToken)}
          <label>支援金額（円）<input id="support-amount" name="amount" type="number" min="100" max="1000000" step="1" required placeholder="100〜1,000,000"></label>
          <div class="quick-amounts" aria-label="金額の例">
            ${[500, 1000, 3000, 10000].map((amount) => `<button type="button" data-amount="${amount}">¥${amount.toLocaleString('ja-JP')}</button>`).join('')}
          </div>
          <dl class="breakdown">
            <div><dt>受ける人へ（85%）</dt><dd id="creator-share">¥0</dd></div>
            <div><dt>運営手数料（15%）</dt><dd id="platform-fee">¥0</dd></div>
          </dl>
          <label>ニックネーム（任意）<input name="supporterName" maxlength="30" autocomplete="name" placeholder="ランキングやページに残る名前"></label>
          <label>応援メッセージ（任意）<textarea name="message" maxlength="200" rows="3" placeholder="応援のひとこと"></textarea></label>
          <label class="check"><input type="checkbox" name="showInRanking" value="true" checked> ランキングに名前と金額を表示する</label>
          <label class="check"><input type="checkbox" name="confirmedAdult" value="true" required> 18歳以上です</label>
          <p class="fine-print">支援は贈与であり、物品・サービス・特典などの対価は約束されません。金額をよく確認してください。</p>
          <button class="button primary wide" type="submit">支援へ進む</button>
        </form>`
      : `<div class="notice">${e(paymentUnavailableReason || '現在、受け取り準備中です。')}</div>`;

  return `
  <article class="profile" style="--accent:${e(page.color)}">
    <header class="profile-header">
      <span class="category">${e(page.category)}</span>
      <h1>${e(page.name)}</h1>
      <p class="tagline large">${e(page.tagline)}</p>
      <p class="activity">${e(page.activity)}</p>
      ${linkList(page.links)}
    </header>
    <dl class="stats hero-stats">
      <div><dt>支援者数</dt><dd>${Number(page.supporter_count || 0).toLocaleString('ja-JP')}</dd></div>
      <div><dt>支援を受けた回数</dt><dd>${Number(page.support_count || 0).toLocaleString('ja-JP')}</dd></div>
      <div><dt>支援総額</dt><dd>${formatYen(page.total_received)}</dd></div>
    </dl>
    <div class="profile-columns">
      <section class="panel">
        <h2>自己紹介</h2>
        <p class="preserve-lines">${e(page.bio)}</p>
        <h2>近況</h2>
        ${posts.length ? posts.map((post) => `<article class="post"><time>${e(formatDate(post.created_at))}</time><p>${e(post.body)}</p></article>`).join('') : '<p class="muted">まだ近況はありません。</p>'}
      </section>
      <aside class="panel support-panel">
        <h2>支援する</h2>
        ${supportPanel}
      </aside>
    </div>
    ${supportMessages.length ? `<section class="panel">
      <h2>応援メッセージ</h2>
      <ul class="support-list">${supportMessages.map((support) => `<li><div><strong>${e(support.supporter_name || '匿名')}</strong> <span class="support-amount">${formatYen(support.amount)}</span><time>${e(formatDateOnly(support.confirmed_at || support.created_at))}</time></div><p>${e(support.message)}</p></li>`).join('')}</ul>
    </section>` : ''}
    <section class="panel">
      <h2>最近の支援</h2>
      ${recentSupports.length ? `<ul class="support-list">${recentSupports.map((support) => `<li><div><strong>${e(support.supporter_name || '匿名の支援者')}</strong><time>${e(formatDate(support.confirmed_at || support.created_at))}</time></div>${support.message ? `<p>${e(support.message)}</p>` : ''}</li>`).join('')}</ul>` : '<p class="muted">まだ支援の記録はありません。</p>'}
    </section>
  </article>`;
}

function authPage({ kind, csrfToken, values = {} }) {
  const isRegister = kind === 'register';
  return `<section class="form-shell">
    <p class="eyebrow">${isRegister ? 'CREATE ACCOUNT' : 'WELCOME BACK'}</p>
    <h1>${isRegister ? 'ページ作成者として登録' : 'ログイン'}</h1>
    <p class="muted">アカウントが必要なのは、ページを作る人だけです。支援する人は登録なしで支払えます。</p>
    <form method="post" action="${isRegister ? '/register' : '/login'}" class="stack-form">
      ${csrfField(csrfToken)}
      ${isRegister ? `<label>表示名<input name="displayName" maxlength="40" required value="${e(values.displayName || '')}"></label>` : ''}
      <label>メールアドレス<input name="email" type="email" maxlength="254" required autocomplete="email" value="${e(values.email || '')}"></label>
      <label>パスワード<input name="password" type="password" minlength="8" maxlength="128" required autocomplete="${isRegister ? 'new-password' : 'current-password'}"></label>
      ${isRegister ? `
        <label class="check"><input type="checkbox" name="agreedToTerms" value="true" required> <a href="/terms" target="_blank" rel="noopener">利用規約</a>と<a href="/privacy" target="_blank" rel="noopener">プライバシーポリシー</a>に同意します</label>
        <label class="check"><input type="checkbox" name="confirmedAdult" value="true" required> 18歳以上です</label>` : ''}
      <button class="button primary wide" type="submit">${isRegister ? '登録する' : 'ログイン'}</button>
    </form>
    <p>${isRegister ? 'すでに登録している方は <a href="/login">ログイン</a>' : '初めての方は <a href="/register">ページ作成者として登録</a>'}</p>
  </section>`;
}

function pageForm({ csrfToken, page = null, values = {} }) {
  const source = { ...(page || {}), ...values };
  const linksByKey = {};
  for (const link of source.links || []) linksByKey[link.key] = link.url;
  if (values.links) for (const link of values.links) linksByKey[link.key] = link.url;
  const categoryOptions = CATEGORIES.map((category) => `<option value="${e(category)}"${source.category === category ? ' selected' : ''}>${e(category)}</option>`).join('');
  return `<section class="form-shell wide-form">
    <p class="eyebrow">${page ? 'EDIT PAGE' : 'NEW PAGE'}</p>
    <h1>${page ? 'ページを編集' : 'ページを作る'}</h1>
    <p class="muted">価格は設定しません。支援金額は、応援する人が決めます。1つのアカウントで複数のページを作れます。</p>
    <form method="post" action="${page ? `/pages/${page.id}/edit` : '/pages'}" class="stack-form">
      ${csrfField(csrfToken)}
      <label>ページ名・名前<input name="name" maxlength="40" required value="${e(source.name || '')}"></label>
      <label>ひとこと<input name="tagline" maxlength="60" required value="${e(source.tagline || '')}" placeholder="何をしている人か、短く"></label>
      <label>活動・目標<input name="activity" maxlength="80" required value="${e(source.activity || '')}"></label>
      <label>カテゴリ<select name="category" required>${categoryOptions}</select></label>
      <label>自己紹介<textarea name="bio" maxlength="600" rows="7" required>${e(source.bio || '')}</textarea></label>
      <label>テーマカラー<input name="color" type="color" value="${e(source.color || '#0f766e')}"></label>
      <fieldset><legend>SNSリンク（任意）</legend>
        ${SNS_SERVICES.map((service) => `<label>${e(service.label)} URL<input name="link_${e(service.key)}" type="url" maxlength="500" placeholder="https://" value="${e(linksByKey[service.key] || '')}"></label>`).join('')}
      </fieldset>
      <button class="button primary wide" type="submit">${page ? '保存する' : 'ページを作る'}</button>
    </form>
    ${page ? `<div class="danger-zone">
      <h2>ページの削除</h2>
      <p class="muted">このページを削除すると、公開ページ、近況の投稿、支援の記録も一緒に消えます。元には戻せません。</p>
      <a class="button danger wide" href="/pages/${page.id}/delete">このページを削除する</a>
    </div>` : ''}
  </section>`;
}

function pageDeleteConfirm({ csrfToken, page }) {
  return `<section class="form-shell">
    <p class="eyebrow">DELETE PAGE</p>
    <h1>ページを削除しますか？</h1>
    <p>「${e(page.name)}」を削除します。公開ページは見られなくなり、このページの近況の投稿と支援の記録も一緒に消えます。削除は取り消せません。</p>
    <p class="muted">すでに入金された支援そのものはStripe側の処理であり、この操作で返金は行われません。</p>
    <form method="post" action="/pages/${page.id}/delete" class="stack-form">
      ${csrfField(csrfToken)}
      <button class="button danger wide" type="submit">削除する</button>
    </form>
    <p><a href="/pages/${page.id}/edit">編集に戻る</a></p>
  </section>`;
}

function statusLabel(support) {
  if (support.status === 'pending') return '決済確認待ち';
  if (support.status === 'failed') return '決済失敗';
  if (support.status === 'cancelled') return 'キャンセル';
  if (support.status === 'refunded') return '返金済み';
  return supportAvailability(support) === 'available' ? '受取可能' : '保留中';
}

function dashboard({ user, pages, supports, totals, csrfToken }) {
  const connectReady = user.stripe_charges_enabled && user.stripe_payouts_enabled;
  const connectPanel = connectReady
    ? `<p class="success-text">Stripeの受け取り設定は完了しています。</p>
       <form method="post" action="/connect/dashboard">${csrfField(csrfToken)}<button class="button secondary" type="submit">Stripeダッシュボードを開く</button></form>`
    : `<p>支援を受け取るには、Stripeで本人確認と口座登録を完了してください。情報はStripe側で扱われ、このサービスはカード情報や身分証画像を受け取りません。</p>
       <form method="post" action="/connect/onboard">${csrfField(csrfToken)}<button class="button primary" type="submit">${user.stripe_account_id ? 'Stripe受け取り設定を続ける' : 'Stripe受け取り設定を始める'}</button></form>`;

  return `<section class="dashboard">
    <div class="dashboard-heading">
      <div><p class="eyebrow">MY PAGE</p><h1>${e(user.display_name)}さんのマイページ</h1><p class="muted">${e(user.email)}</p></div>
      <div class="heading-actions"><a class="button primary" href="/pages/new">新しいページを作る</a><form method="post" action="/logout">${csrfField(csrfToken)}<button class="button ghost" type="submit">ログアウト</button></form></div>
    </div>

    <section class="panel connect-panel"><h2>受け取り設定</h2>${connectPanel}</section>

    <dl class="stats dashboard-stats">
      <div><dt>支援総額</dt><dd>${formatYen(totals.total_received)}</dd></div>
      <div><dt>あなたの受取分（85%）</dt><dd>${formatYen(totals.total_creator_amount)}</dd></div>
      <div><dt>保留中</dt><dd>${formatYen(totals.holding_amount)}</dd></div>
      <div><dt>受取可能</dt><dd>${formatYen(totals.available_amount)}</dd></div>
    </dl>

    <section>
      <h2>自分のページ</h2>
      <div class="card-grid">
      ${pages.length ? pages.map((page) => `<article class="creator-card" style="--accent:${e(page.color)}">
        <span class="category">${e(page.category)}</span><h3><a href="/pages/${e(page.id)}">${e(page.name)}</a></h3>
        <p>${e(page.tagline)}</p>
        <dl class="stats compact"><div><dt>支援者数</dt><dd>${page.supporter_count}</dd></div><div><dt>回数</dt><dd>${page.support_count}</dd></div><div><dt>総額</dt><dd>${formatYen(page.total_received)}</dd></div></dl>
        <div class="card-actions"><a href="/pages/${e(page.id)}">公開ページ</a><a href="/pages/${e(page.id)}/edit">編集</a></div>
        <form method="post" action="/pages/${e(page.id)}/posts" class="post-form">${csrfField(csrfToken)}<label>近況を書く<textarea name="body" maxlength="280" rows="2" required placeholder="任意の近況です"></textarea></label><button class="button secondary" type="submit">投稿</button></form>
      </article>`).join('') : '<div class="empty">まだページがありません。</div>'}
      </div>
    </section>

    <section class="panel">
      <h2>受け取った支援</h2>
      ${supports.length ? `<div class="table-wrap"><table><thead><tr><th>日時</th><th>ページ</th><th>支援者</th><th>支援額</th><th>手数料</th><th>受取分</th><th>状態</th><th>受取可能日</th></tr></thead><tbody>
        ${supports.map((support) => `<tr><td>${e(formatDate(support.created_at))}</td><td>${e(support.page_name)}</td><td>${e(support.supporter_name || '匿名の支援者')}</td><td>${formatYen(support.amount)}</td><td>${formatYen(support.fee_amount)}</td><td>${formatYen(support.creator_amount)}</td><td><span class="status">${e(statusLabel(support))}</span></td><td>${support.available_at ? e(formatDate(support.available_at)) : '-'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">まだ支援はありません。</p>'}
    </section>
  </section>`;
}

function reportForm({ csrfToken, supportId = '', pageId = '' }) {
  return `<section class="form-shell wide-form">
    <p class="eyebrow">REPORT</p>
    <h1>トラブル報告</h1>
    <p class="muted">運営が対応するのは、不正利用、未成年の利用、なりすましなどです。利用者同士の感情に関する行き違いは、当事者間で解決してください。</p>
    <form method="post" action="/reports" class="stack-form">
      ${csrfField(csrfToken)}
      <label>分類<select name="category" required>${REPORT_CATEGORIES.map((category) => `<option value="${e(category)}">${e(category)}</option>`).join('')}</select></label>
      <div class="two-col">
        <label>対象の支援ID（分かる場合）<input name="supportId" type="number" min="1" step="1" value="${e(supportId)}" placeholder="完了画面の支援ID"></label>
        <label>対象ページID（分かる場合）<input name="pageId" type="number" min="1" step="1" value="${e(pageId)}"></label>
      </div>
      <label>対象を特定する情報<textarea name="targetInfo" maxlength="300" rows="3" required placeholder="支援した日時、支援先のページ名など"></textarea></label>
      <label>お名前（任意）<input name="reporterName" maxlength="40"></label>
      <label>連絡先（任意）<input name="contact" maxlength="120" placeholder="メールアドレスなど"></label>
      <label>内容<textarea name="body" maxlength="1000" rows="6" required></textarea></label>
      <button class="button primary wide" type="submit">報告する</button>
    </form>
  </section>`;
}

function mockCheckout({ support, page, token, csrfToken }) {
  return `<section class="form-shell checkout">
    <p class="eyebrow">MOCK CHECKOUT</p>
    <h1>モック決済の確認</h1>
    <p>${e(page.name)}さんへ <strong>${formatYen(support.amount)}</strong> を支援します。</p>
    <dl class="breakdown">
      <div><dt>受ける人へ（85%）</dt><dd>${formatYen(support.creator_amount)}</dd></div>
      <div><dt>運営手数料（15%）</dt><dd>${formatYen(support.fee_amount)}</dd></div>
    </dl>
    <p class="notice">これは画面と流れを確認するためのモックです。実際のカード決済は行われません。</p>
    <form method="post" action="/mock-checkout/${e(support.id)}/complete">
      ${csrfField(csrfToken)}<input type="hidden" name="token" value="${e(token)}">
      <button class="button primary wide" type="submit">モック決済を完了する</button>
    </form>
    <form method="post" action="/mock-checkout/${e(support.id)}/cancel" class="spaced">
      ${csrfField(csrfToken)}<input type="hidden" name="token" value="${e(token)}">
      <button class="button ghost wide" type="submit">キャンセルする</button>
    </form>
  </section>`;
}

function supportStatus({ support, page }) {
  const heading = support.status === 'confirmed'
    ? '支援が記録されました'
    : support.status === 'cancelled'
      ? '支援はキャンセルされました'
      : support.status === 'failed'
        ? '決済を確認できませんでした'
        : '決済結果を確認しています';
  const detail = support.status === 'confirmed'
    ? `${formatDate(support.available_at)}から受取可能として表示されます。`
    : support.status === 'pending'
      ? 'Stripeからの決済完了通知を受け取ると、支援記録が確定します。この画面を少し待って再読み込みしてください。'
      : '詳しい状況は、対象の支援IDを添えてトラブル報告フォームからお知らせください。';
  return `<section class="form-shell status-page">
    <p class="eyebrow">SUPPORT #${e(support.id)}</p>
    <h1>${e(heading)}</h1>
    <p>${e(page.name)}さんへの支援 <strong>${formatYen(support.amount)}</strong></p>
    <dl class="breakdown">
      <div><dt>受ける人へ（85%）</dt><dd>${formatYen(support.creator_amount)}</dd></div>
      <div><dt>運営手数料（15%）</dt><dd>${formatYen(support.fee_amount)}</dd></div>
      <div><dt>状態</dt><dd>${e(statusLabel(support))}</dd></div>
    </dl>
    <p>${e(detail)}</p>
    <p class="muted">支援ID：${e(support.id)}（報告時に使えます）</p>
    <a class="button primary wide" href="/pages/${e(page.id)}">ページへ戻る</a>
  </section>`;
}

function legalPage({ html }) {
  return `<article class="legal panel">${html}</article>`;
}

function simplePage({ heading, body, href = '/', linkText = 'トップへ戻る' }) {
  return `<section class="form-shell status-page"><h1>${e(heading)}</h1><p>${e(body)}</p><a class="button primary wide" href="${e(href)}">${e(linkText)}</a></section>`;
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
};
