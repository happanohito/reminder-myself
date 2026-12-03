import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { createGeminiParser } from './gemini.js';
import { handleReminderInteraction, registerMessage, sendReminder } from './reminders.js';
import { openReminders } from './store.js';

const token = process.env.DISCORD_TOKEN?.trim();
if (!token) {
  console.error('DISCORD_TOKEN を環境変数または .env に設定してください。');
  process.exit(1);
}

const dbPath = process.env.REMINDER_DB_PATH || 'data/reminders.sqlite';
const debug = process.env.REMINDER_DEBUG === '1';
const geminiKey = process.env.GEMINI_API_KEY?.trim();
const geminiRequest = debug ? (...args) => {
  console.log('Gemini API リクエスト送信');
  return fetch(...args);
} : fetch;
const infer = geminiKey ? createGeminiParser(geminiKey, geminiRequest) : undefined;
mkdirSync(dirname(dbPath), { recursive: true });
const store = openReminders(dbPath);
const client = new Client({
  intents: [GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
  rest: { timeout: 10_000 },
});
const stop = new AbortController();
const CLEANUP_INTERVAL = 60 * 60 * 1000;
let readyAt;
let poller;
let nextCleanupAt = 0;

async function poll() {
  while (!stop.signal.aborted) {
    try {
      if (client.isReady()) {
        const now = Date.now();
        if (now >= nextCleanupAt) {
          store.prune(now);
          nextCleanupAt = now + CLEANUP_INTERVAL;
        }
        while (!stop.signal.aborted) {
          const now = Date.now();
          const reminder = store.claim(now);
          if (!reminder) break;
          try {
            await sendReminder(client.rest, reminder, readyAt, now);
            store.finish(reminder);
          } catch (error) {
            console.error('通知を送信できなかったため再試行します。', reminder.id, error.code ?? error.name);
            store.retry(reminder, Date.now());
          }
        }
      }
    } catch (error) {
      console.error('予約を処理できませんでした。', error.code ?? error.name);
    }
    await sleep(5_000, undefined, { signal: stop.signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
  }
}

client.once(Events.ClientReady, connectedClient => {
  readyAt = Date.now();
  console.log('Bot が Discord に接続しました。', connectedClient.user.tag);
  if (infer) console.log('Geminiの自由文解析が有効です。');
  poller = poll();
});
client.on(Events.Raw, packet => {
  if (stop.signal.aborted || packet.t !== 'MESSAGE_CREATE') return;
  const message = packet.d;
  if (debug) {
    console.log('メッセージイベント受信', {
      inGuild: Boolean(message.guild_id),
      fromBot: Boolean(message.author.bot),
      hasContent: Boolean(message.content),
      channelType: message.channel_type,
    });
  }
  registerMessage(store, client, message, infer)
    .then(result => {
      if (debug) console.log('DM処理結果', result);
    })
    .catch(error => {
      console.error('登録処理に失敗しました。', message.id, error.code ?? error.name);
    });
});
client.on(Events.InteractionCreate, interaction => {
  if (stop.signal.aborted) return;
  handleReminderInteraction(store, interaction).catch(error => {
    console.error('予約の操作に失敗しました。', interaction.id, error.code ?? error.name);
  });
});
client.on(Events.Error, error => console.error('Discord 接続エラー。', error.code ?? error.name));

async function shutdown() {
  if (stop.signal.aborted) return;
  stop.abort();
  try {
    await poller;
    await client.destroy();
  } finally {
    store.close();
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shutdown().catch(error => {
      console.error('終了処理に失敗しました。', error.code ?? error.name);
      process.exitCode = 1;
    });
  });
}

try {
  await client.login(token);
} catch (error) {
  console.error('Discord にログインできませんでした。', error.code ?? error.name);
  process.exitCode = 1;
  await shutdown();
}
