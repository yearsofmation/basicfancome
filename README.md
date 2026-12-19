# ベーシックファンカム 本番アプリ

金額を支援者が決める、単発専用の投げ銭プラットフォームです。受け取る人は価格を設定しません。支援は贈与として扱い、対価は約束しません。

トップ見出しは「国がやらないなら、みんなでやろう。」です。運営についてとスポンサー枠は全ページ下部に置いています。

## 実装済みの仕様

- 単発の支援のみ。継続課金はありません
- 支援金額は支援者が `¥100`〜`¥1,000,000` の範囲で決定
- 手数料は15%。受け取る人へ85%、運営へ15%
- Stripe Connectのダイレクトチャージで、プラットフォームは支援金を預かりません
- 手数料はPaymentIntentの `application_fee_amount` として徴収します
- ページには、確定した支援だけを集計して支援者数・支援回数・支援総額を表示
- 誰でもページ作成可能。カテゴリは参加条件ではなくタグです
  - 学生／シングルマザー／アーティスト／ただ何もしたくない人／プログラマー／ゲーム開発者／個人事業主／その他
- SNSリンクはX、YouTube、Twitch、Instagramに対応し、想定ドメインのHTTPS URLだけを受け付けます
- 1アカウントで複数ページを作成・編集可能
- 自分のページへの支援はサーバー側で拒否。ログイン中に加え、ログアウト後も同じブラウザでは不透明な所有者トークンで作成者を認識して拒否します（ブラウザや端末を変えた場合までは同一人物と判定できません）
- 支援する人は会員登録不要。支援時にも18歳以上確認を必須化
- ページ作成者の登録では、利用規約への同意と18歳以上確認がなければサーバー側で登録を拒否
- 支援確定から3日間は「保留中」、3日経過後は「受取可能」と表示（1件20万円以上の支援は14日間）
- ページ作成者による任意の近況投稿
- トラブル報告フォーム
  - 返金／不正利用の疑い／なりすまし報告／未成年の課金について／その他
  - 支援ID・ページID・対象を特定する情報を入力可能
- 利用規約、プライバシーポリシー、特定商取引法に基づく表記を `legal/` の原案から表示
- パスワードはscryptでハッシュ化し、セッションはハッシュ化したトークンで管理
- CSRF対策、基本的なレート制限、セキュリティヘッダーを実装

## 技術構成

- Node.js 22.5以上（開発確認はNode.js 24）
- Express
- SQLite（Node.js標準の `node:sqlite`）
- Stripe Node SDK
- サーバーサイドレンダリング。ビルド工程はありません

小さな単一サーバーで動くため、Dockerが使えて永続ボリュームを `/data` に接続できる月額0〜数百円規模のホスティングに向いています。SQLiteファイルが消える無料プランでは本番データを保持できないため、必ず永続ディスク／ボリュームを使ってください。

## ローカル起動

### 1. 依存パッケージを入れる

```bash
cd ~/workspace/tip-platform/app
npm install
```

### 2. 環境変数を用意する

```bash
cp .env.example .env
```

モック確認だけなら、`.env` のままでも、Stripeキーが空なら自動でモックモードになります。明示する場合は次のとおりです。

```dotenv
PAYMENT_MODE=mock
APP_URL=http://localhost:3000
DATABASE_PATH=./data/basicfancome.sqlite
```

### 3. 起動する

```bash
npm start
```

ブラウザで <http://localhost:3000> を開きます。

ヘルスチェックは <http://localhost:3000/healthz> です。

### モックモードで確認できる流れ

1. 「ページを作る」から作成者登録をする
2. ページを作成する
3. 別のブラウザ、またはログアウトした状態で公開ページを開く
4. 金額、表示名、メッセージを入力し、18歳以上確認をして支援へ進む
5. モック決済画面で「モック決済を完了する」を押す
6. 作成者としてログインし、マイページで支援額、85%の受取分、15%の手数料、「保留中」を確認する

モックモードでは、受け取り設定ボタンもモック完了扱いになります。実際のカード決済や送金は行われません。

## テスト

```bash
npm run check
npm test
npm run smoke
```

`npm run smoke` は一時SQLiteを使い、登録、ページ作成、自分のページへの支援拒否、ゲスト支援、モック確定、マイページの保留表示、トラブル報告、法務ページ表示までをHTTPで確認します。

## Stripeテストモード

### 環境変数

Stripeダッシュボードのテスト用キーを、環境変数またはホスティング側の秘密情報として設定します。コードへ直接書かないでください。

```dotenv
NODE_ENV=development
PAYMENT_MODE=stripe
APP_URL=http://localhost:3000
DATABASE_PATH=./data/basicfancome-test.sqlite
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

`STRIPE_PUBLISHABLE_KEY` は現在のホスト型Checkoutでは画面表示に必須ではありませんが、将来の組み込み決済用に読み込めるよう用意しています。実際の決済開始には秘密キーとWebhook秘密情報が必要です。

### Webhookをローカルへ転送する

Stripe CLIを使う場合、通常イベントとConnectイベントの両方を転送します。

```bash
stripe listen \
  --forward-to http://localhost:3000/webhooks/stripe \
  --forward-connect-to http://localhost:3000/webhooks/stripe
```

表示された `whsec_...` を `STRIPE_WEBHOOK_SECRET` に設定し、アプリを再起動してください。

アプリは次のイベントを処理します。

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.expired`
- `payment_intent.succeeded`
- `payment_intent.payment_failed`
- `charge.refunded`
- `account.updated`

支援レコードはWebhookで決済完了を確認したときに `confirmed` になります。成功画面へ戻っただけでは確定しません。WebhookのイベントIDで二重処理を防ぎます。

### 受け取り側のオンボーディング

1. ページ作成者がマイページの「Stripe受け取り設定を始める」を押します
2. アプリがExpressアカウントを作成します
3. Stripeホスト型オンボーディングへ移動します
4. 本人確認と口座登録はStripe側で完了します
5. `account.updated` Webhookとダッシュボード表示時の再取得で、決済可否・入金可否・提出状態を同期します

Stripe設定が完了していない作成者のページでは、Stripeモードの支援フォームを表示しません。

## 本番環境

### 必須の環境変数

```dotenv
NODE_ENV=production
PAYMENT_MODE=stripe
APP_URL=https://basicfancome.com
DATABASE_PATH=/data/basicfancome.sqlite
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PUBLISHABLE_KEY=pk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
TRUST_PROXY=1
```

`TRUST_PROXY=1` は、信頼できるホスティング事業者のHTTPSプロキシ配下でのみ設定してください。

### Stripeダッシュボード側の設定

1. ConnectでExpress、Stripeホスト型オンボーディング、ダイレクトチャージを使う構成にします
2. Webhookエンドポイントを登録します
   - URL: `https://basicfancome.com/webhooks/stripe`
   - 接続先アカウントのイベントを受け取る設定にします
   - 上記の処理対象イベントを選択します
3. 発行されたWebhook署名秘密を `STRIPE_WEBHOOK_SECRET` に設定します
4. テストカードとテスト用Connectアカウントで、支援確定、手数料、返金、チャージバック相当の通知を確認します

### Dockerで起動する

```bash
docker build -t basicfancome .
docker volume create basicfancome-data
docker run -d \
  --name basicfancome \
  --env-file .env.production \
  -e DATABASE_PATH=/data/basicfancome.sqlite \
  -v basicfancome-data:/data \
  -p 3000:3000 \
  basicfancome
```

`.env.production` はGit管理せず、ホスティング事業者の秘密情報機能を使う方法を優先してください。

### ホスティング例

#### Render

- New Web ServiceでこのDockerfileを選びます
- Health Check Pathに `/healthz` を設定します
- Persistent Diskを `/data` に接続します
- 環境変数をSettingsから設定します
- 独自ドメイン `basicfancome.com` を接続し、HTTPSが有効になってから `APP_URL` を本番URLへ合わせます

無料枠の再起動やディスク条件は変わるため、公開前に永続ディスクが維持されるプランか確認してください。

#### Fly.io

```bash
fly launch --dockerfile Dockerfile
fly volumes create basicfancome_data --size 1
fly secrets set \
  PAYMENT_MODE=stripe \
  APP_URL=https://basicfancome.com \
  STRIPE_SECRET_KEY=... \
  STRIPE_PUBLISHABLE_KEY=... \
  STRIPE_WEBHOOK_SECRET=...
```

`fly.toml` のマウント先を `/data` にし、`DATABASE_PATH=/data/basicfancome.sqlite` を設定してください。秘密キーを `fly.toml` へ書かないでください。

#### Fly.io（GitHub Actionsで自動デプロイ）

`.github/workflows/fly-deploy.yml` を用意してあるので、GitHubに置けば main への push で自動デプロイされる。

手順：

1. このディレクトリを GitHub リポジトリにする（リポジトリ名は任意、例：basicfancome）
2. Fly.io でデプロイ用トークンを発行する（ダッシュボードの Access Tokens、または `flyctl tokens create deploy`）
3. GitHub リポジトリの Settings > Secrets and variables > Actions に、名前 `FLY_API_TOKEN` でそのトークンを登録する
4. main ブランチへ push すると、ワークフローが自動でデプロイする

初回だけの注意：fly.toml は `/data` にボリューム `basicfancome_data` をマウントする。ワークフローが「ボリュームが無ければ作成する」ステップを含むので通常は自動で用意されるが、手動で作る場合は次を実行する。

```bash
flyctl volumes create basicfancome_data --region nrt --size 1 --app basicfancome
```

デプロイ後、https://basicfancome.fly.dev/healthz で疎通を確認する。独自ドメイン接続後は fly.toml の `APP_URL` を https://basicfancome.com に戻す。

#### Railway

- Dockerfileでデプロイします
- Volumeを `/data` に接続します
- Variablesに本番環境変数を設定します
- 独自ドメインとHTTPSを設定します

## 3日保留についての注意

アプリは、Webhookで確定した日時を起点に受取可能日を計算し（通常3日後、1件20万円以上の支援は14日後）、それまでは「保留中」、経過後は「受取可能」と表示します。

これはアプリ内の表示と集計です。Stripeから銀行口座への実際の入金タイミングは、Connectアカウントの入金スケジュールやStripe側の審査状態でも変わります。実際の資金も厳密に3日止める必要がある場合は、公開前にStripe側の入金設定と運用方法を別途確認してください。

## Stripe手数料についての公開前確認

コードは、支援額の15%ちょうどを `application_fee_amount` に設定します。ダイレクトチャージでは、Stripe決済手数料や責任分担がConnectの構成とアカウント設定の影響を受けます。

そのため、テストモードのBalance Transactionsで次を必ず確認してください。

- 支援者への請求額
- アプリケーション手数料が支援額の15%であること
- Stripe決済手数料が想定した側から差し引かれていること
- 受け取る人の純受取額が、公開している85%の説明と一致すること

純受取額が説明と一致しない場合は、公開前にConnectの料金負担設定または手数料計算を見直してください。

## データ

SQLiteには次の情報を保存します。

- 作成者アカウントとセッション
- ページ、SNSリンク、近況
- 支援の金額内訳、状態、Stripe ID、確定日時、受取可能日時
- Webhook処理済みイベントID
- トラブル報告

カード番号は保存しません。カード情報はStripe Checkoutで処理されます。

本番では `DATABASE_PATH` のある永続ボリュームを定期的にバックアップしてください。

## 法務ページ

`legal/terms.md`、`legal/privacy.md`、`legal/tokushoho.md` を表示します。これらは `~/workspace/tip-platform/legal/` の原案をアプリへ組み込んだものです。

原案の未記入欄はそのまま残しています。公開前に、少なくとも事業者所在地、電話番号、メールアドレス、制定日等を確認し、必要に応じて専門家の確認を受けてください。

## ディレクトリ

```text
app/
├─ src/
│  ├─ server.js          ルート、認証、支援、Webhook
│  ├─ db.js              SQLite初期化とテーブル作成
│  ├─ stripe-service.js  Connect、Checkout、Webhook検証
│  ├─ utils.js           金額・手数料・検証・ハッシュ
│  └─ views.js           サーバーサイドHTML
├─ public/               CSS、ブラウザ用JS、アイコン
├─ legal/                規約・プライバシー・特商法表記
├─ scripts/smoke-test.js HTTPスモークテスト
├─ test/utils.test.js    単体テスト
├─ Dockerfile
└─ .env.example
```

## 未実装・運用判断が残るもの

- 運営者専用の報告閲覧・対応管理画面はありません。報告はSQLiteの `reports` テーブルに保存されます
- メール送信機能（登録確認、支援通知、パスワード再設定）はありません
- パスワード再設定フローはありません
- 画像アップロード、アバター画像、ページの公開停止などの管理機能はありません
- 実際のStripeテストキーを使った決済確認は、キーを環境へ設定した後に行う必要があります
- Stripe側の実際の入金スケジュールをアプリの3日表示と完全一致させる設定は未実装です
