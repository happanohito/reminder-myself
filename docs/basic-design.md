# 基本設計

Node.js上のJavaScriptでDiscord Botを動かす。discord.jsでDMとボタン操作をGatewayから受信し、Discord APIへ確認メッセージと通知を送る。予約状態はSQLiteに保存し、Botが5秒間隔で期限を確認する。

1. 入力されたDMから時刻と用件を読み取り、確定した通知時刻で予約を保存する。
2. 同じDMに登録結果を返信する。編集や取り消しでは、登録者とDMを照合して予約を更新する。
3. 指定時刻を迎えた予約をSQLiteから取得し、DMへ送信する。送信に失敗した場合は30秒後に再試行する。

## 起動と動作確認

1. Discord Developer Portalでアプリを作成し、Bot画面でBotトークンを発行する。Installation画面でGuild Installを有効にし、`bot` スコープのインストールリンクで自分のサーバーに追加する。サーバーのメンバー一覧からBotのDMを開く。[Discord公式の設定手順](https://docs.discord.com/developers/quick-start/getting-started#step-1-creating-an-app)
2. Node.js 22.13以降を使い、`npm ci` と `cp .env.example .env` を実行する。`.env` の `DISCORD_TOKEN` にBotトークンを設定して `npm start` を実行する。
3. BotのDMで `1分後 動作確認` を送る。登録結果の返信、編集、取り消し、本人への通知を試す。リポジトリ内のテストは `npm test` で実行する。

データベースは既定で `data/reminders.sqlite` に作成する。別の保存先を使う場合は `REMINDER_DB_PATH` を指定する。

DMの受信を確認するときは `REMINDER_DEBUG=1 npm start` で起動する。起動時に接続先のBot名が表示され、受信ログにはメッセージ本文の有無だけが記録される。

## Geminiの設定

Google AI Studioで無料枠のプロジェクトからAPIキーを作り、既存の `.env` に `GEMINI_API_KEY=発行したキー` を追加してBotを再起動する。既定モデルの Gemini 3.1 Flash-Lite はテキスト処理に無料枠がある。プロジェクトに適用される上限はAI Studioで確認できる。[APIキーの作成](https://aistudio.google.com/api-keys) · [料金](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) · [プロジェクトの利用上限](https://aistudio.google.com/rate-limit)

有効化すると、時刻や通知を示す語句のある自由文とその送信日時がGoogleに送られる。無料枠の入力と出力はGoogleのサービス改善に利用される場合がある。機密情報や個人情報を含む用件には定型書式を使い、Botに直接「時刻＋用件」と送る際は通知依頼の文言を省く。[Gemini APIの利用規約](https://ai.google.dev/gemini-api/terms)
