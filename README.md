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

設計資料は [要件定義](docs/requirements.md)、[基本設計](docs/basic-design.md)、[詳細設計](docs/detailed-design.md) にあります。
