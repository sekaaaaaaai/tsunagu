# tsunagu

名刺管理

無料のデプロイ環境でも軽快に動くことを目指す、個人向けの名刺管理アプリ。

React / TypeScript / Vite、Hono / Cloudflare Workers、D1、R2で構成する個人向けアプリです。SitesのChatGPT認証で本人の名刺だけを保存・取得します。

## Django・Oracle E2版

Django版は `oracle/` にあります。MacではSQLite、本番ではPostgreSQLを使い、家計簿と同じOracle E2に専用サービスとして配置します。

```sh
cd oracle
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
export DJANGO_DEBUG=true
python manage.py test
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

`http://127.0.0.1:8000/` で、ローカルに作成したアカウントでログインします。本番とは独立したDBと非公開の画像保存領域を使います。[Oracle E2デプロイ手順](docs/oracle-e2-deployment.md)

### 写真から名刺を登録

「名刺を登録」を開き、カメラの使用を許可します。名刺を枠に合わせて静止すると自動で撮影し、OpenAIの `gpt-6-luna` が氏名・会社・部署・役職・メール・電話をフォームの空欄に入力します。内容と写真を確認し、「名刺を登録」を押すと保存されます。

「手入力する」を押すと登録フォームが開きます。保存済みの写真を使う場合は、フォームの「写真を選ぶ」から画像を選び、「写真から読み取る」を押します。

写真を撮影・選択すると、端末上で名刺の切り抜き、傾き補正、色調補正を行います。写真の四隅が判別できる場合に切り抜きと傾き補正を適用し、補正結果を読み取りと保存に使います。

手元でも試す場合は、APIキーを記したファイルのパスを `OPENAI_CARD_API_KEY_FILE` に設定してからDjangoを起動します。

---

## 既存のSites版

以下はReact・Cloudflare Workersを使うSites版の説明です。

## アプリ

https://tsunagu-mobile-preview.amusedharp20.chatgpt.site

このChatGPTアカウントだけがアクセスできる非公開の配信先です。Safari / Chromeで開き、必要に応じてChatGPTにログインしてください。初版はデプロイ済みで、以前の画面モックから実際に保存するアプリに切り替わっています。

CloudflareリソースはChatGPT Sitesの管理環境にあり、ユーザー個人のCloudflareアカウントへはデプロイしていません。個人のCloudflareアカウントの認証・課金設定は行っていません。

ホーム画面に追加すると、専用アイコンと「tsunagu」の名前で開けます。iPhoneはSafariの共有メニューから「ホーム画面に追加」、AndroidはChromeのメニューから「ホーム画面に追加」または「アプリをインストール」を選びます。先にアプリを開いてログインしてください。実機での追加操作は未確認です。オフライン利用には対応していません。

## 初版の機能

- 名刺の登録・詳細・編集・削除。氏名だけでも登録可能。
- 空白区切りのAND検索、タグ絞り込み、お気に入り。
- 名刺写真の端末内縮小と非公開保存。JPEG・PNG・WebP対応。
- 交換日とメモ、出会いのメモのひな形、登録時の重複候補表示。
- CSVエクスポート（写真は含まない）。
- 所有者チェック、別オリジンからの更新拒否、更新番号による上書き競合検知。
- ライト／ダーク／自動の表示モード。初期設定は端末に合わせる自動モード。
- 新しい順／氏名順／会社順／交換日順の並べ替え。
- 基本項目から始める登録フォームと「保存して次を登録」。
- 文字入力の下書き自動保存・復元と、一覧へ戻る際の条件・位置の維持。

画面上部の「表示モード」で切り替えます。選択は同じブラウザに保存され、次回表示にも反映します。「自動」では端末のライト／ダーク変更にも追従します。保存先DBや名刺写真の色は変更しません。

無料運用を意識し、名刺は1人3,000件、保存写真は1枚3MBまでに制限しています。OCR、CSVインポート、プッシュ通知、チーム共有、ストア配信のネイティブアプリは含みません。スマートフォンのブラウザで使うWebアプリです。

下書きは本人用のサーバー領域に1件保存します。選択した写真は下書きには含まず、復元後に選び直す必要があります。複数画面での下書き競合は通知し、他の画面の入力を勝手に上書きしません。

## 開発と確認

Node.js 24以上を使用します。

```sh
npm ci
npm run typecheck
npm run build
npm test
```

テストはMiniflareのローカルD1/R2に対するAPI統合テストです。実データや本番の名刺には触れません。`npm run dev` はViteによる画面のみの開発サーバーで、認証とAPIは配信先かAPIテスト環境で確認します。

DB変更時は `db/schema.ts` を更新し、`npm run db:generate` でマイグレーションを追加します。適用済みのSQLとDrizzleの履歴は変更しないでください。

## 設計資料

- [技術構成・無料枠・実装方針](docs/architecture.md)
- [画面モックアップの説明](docs/mockups/README.md)
- [画面モックアップ原本](docs/mockups/meishi-mockup.html)
- [スマートフォン向けブラウザプレビュー](preview/README.md)
- [現在の構成・配信・無料運用の前提](docs/deployment.md)
- [競合アプリから得た開発ヒント](docs/competitor-insights.md)
- [使いやすさの改善計画](docs/roadmap.md)
- [GPT-6 LunaによるOCR評価・費用試算](docs/ocr-evaluation.md)

## 開発ルール

- 機能追加・変更ごとに `main` から作業ブランチを作成する。
- `feat/<topic>`、`fix/<topic>`、`docs/<topic>`、`chore/<topic>` を使う。
- 変更内容に適した確認を行い、コミット・リモートへのプッシュまで実施する。
- `main` への直接コミットはリポジトリ初期化のみ。以降は作業ブランチを使う。
- 秘密情報や実際の名刺データ・画像をコミットしない。

詳細は [AGENTS.md](AGENTS.md) を参照。
