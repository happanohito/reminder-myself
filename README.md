# Reminder Myself

DiscordのDMで使う個人向けのリマインダーBotです。時刻と用件を送ると予約が登録され、指定時刻に同じDMで本人にメンションします。登録時の返信から、通知前に日時と用件を編集したり、予約を取り消したりできます。予約はSQLiteに保存されます。

## 入力例

| Botに送るDM | 通知時刻 |
| --- | --- |
| `30m カップ麺` | 30分後 |
| `10` または `10s` | 10秒後に「時間になりました。」と通知 |
| `10分後` | 10分後に「時間になりました。」と通知 |
| `十二分後動作確認` | 12分後 |
| `21:00 ゴミ出し` | 次に来る21:00 |
| `明日 ゴミ出し` | 翌日の09:00 |
| `2026/12/31 支払い` | 指定日の09:00 |

日時は日本時間で扱います。Geminiを有効にすると、`ゴミ出しは明日の夜9時に教えて` のような自由文も使えます。

## Discord Botとの連携と起動

**利用にはDiscord Botとの連携が必要です。** Discord Developer PortalでBot用のアプリを作成し、Botトークンを発行します。**Installation → Guild Install** で `bot` スコープを選び、インストールリンクから自分のDiscordサーバーにBotを追加します。[連携手順の詳細](docs/basic-design.md#起動と動作確認)

Node.js 22.13以降で、プロジェクトのフォルダから実行します。

```bash
npm ci
test -f .env || cp .env.example .env
```

`.env` の `DISCORD_TOKEN` に発行したBotトークンを設定し、`npm start` で起動します。接続が完了したら、Discordのサーバーにあるメンバー一覧からBotのDMを開き、`1分後 動作確認` と送ってください。自由文解析を有効にする場合は、`.env` に `GEMINI_API_KEY` も設定します。[Geminiの設定](docs/basic-design.md#geminiの設定)

定刻に通知するにはBotの常時稼働が必要です。停止中に期限を迎えた登録済みの予約は、復旧後に遅延通知として送られます。

開発中は `npm run dev` で起動すると、`src/bot.js` やそこから読み込むJavaScriptを保存するたびにBotが自動で再起動します。`.env` を変えたときは手動で起動し直してください。

## サーバーでGoogle Cloud Secret Managerを使う

systemdが動くCompute Engine VMで、Botを実行するユーザーから起動します。起動・停止には `sudo` が必要です。VMに `cloud-platform` スコープを設定し、割り当てたサービスアカウントに2件のシークレットそれぞれの `roles/secretmanager.secretAccessor` を付与してください。[アクセス権の設定](https://docs.cloud.google.com/secret-manager/docs/access-secret-version)

既存のBotが動いている場合は、切り替える前に現在の方法で停止してください。サーバーのプロジェクトフォルダで実行します。

```bash
./scripts/with-secrets.sh start
./scripts/with-secrets.sh status
./scripts/with-secrets.sh logs
./scripts/with-secrets.sh stop
```

既定のGoogle Cloudプロジェクトは `project-9e710004-bb5d-4e33-b76` です。別のプロジェクトを使う場合は `start PROJECT_ID` と指定できます。

起動したBotはSSHやコンソールを閉じても稼働します。Botの異常終了やシークレット取得の失敗時はsystemdが15秒後に再試行します。明示的に停止するには `stop` を使います。インスタンスを再起動した場合は `start` を実行してください。[systemd-runのドキュメント](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html)

起動のたびに `argus-discord-token` と `argus-prod-gemini-api-key` の `latest` を取得し、`DISCORD_TOKEN` と `GEMINI_API_KEY` としてBotに渡します。同名の `.env` 設定より優先されます。最新版に切り替えるには `stop` の後に `start` を実行します。

`gcloud` は取得のたびに一時設定を使い、VMのサービスアカウントで認証します。一時設定は取得後に削除されます。

設計資料は [要件定義](docs/requirements.md)、[基本設計](docs/basic-design.md)、[詳細設計](docs/detailed-design.md) にあります。
