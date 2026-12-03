import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ChannelType, ModalBuilder } from 'discord.js';
import { formatJst, parseReminder } from '../src/parse.js';
import { createGeminiParser } from '../src/gemini.js';
import { handleReminderInteraction, registerMessage, sendReminder } from '../src/reminders.js';
import { openReminders } from '../src/store.js';

const sentAt = Date.parse('2026-12-03T18:00:30+09:00');

test('相対指定・24時間表記・日付指定をJSTで解釈する', () => {
  const cases = [
    ['10', '2026-12-03 18:00:40 JST'],
    ['10s', '2026-12-03 18:00:40 JST'],
    ['10秒', '2026-12-03 18:00:40 JST'],
    ['10秒後動作確認', '2026-12-03 18:00:40 JST'],
    ['十二秒後 カップ麺', '2026-12-03 18:00:42 JST'],
    ['301秒後', '2026-12-03 18:05:31 JST'],
    ['3600', '2026-12-03 19:00:30 JST'],
    ['30m カップ麺', '2026-12-03 18:30:30 JST'],
    ['30分後 カップ麺', '2026-12-03 18:30:30 JST'],
    ['十二分後 カップ麺', '2026-12-03 18:12:30 JST'],
    ['二時間後 ゴミ出し', '2026-12-03 20:00:30 JST'],
    ['24時間後 ゴミ出し', '2026-12-04 18:00:30 JST'],
    ['二十四時間後 ゴミ出し', '2026-12-04 18:00:30 JST'],
    ['千二百三十四分後 支払い', '2026-12-04 14:34:30 JST'],
    ['21:00 ゴミ 出し', '2026-12-03 21:00:00 JST'],
    ['18:00 支払い', '2026-12-04 18:00:00 JST'],
    ['00:00 ゴミ出し', '2026-12-04 00:00:00 JST'],
    ['23:59 ゴミ出し', '2026-12-03 23:59:00 JST'],
    ['12/10 支払い', '2026-12-10 09:00:00 JST'],
    ['12/3 支払い', '2027-12-03 09:00:00 JST'],
    ['2/29 支払い', '2028-02-29 09:00:00 JST'],
    ['明日 ゴミ出し', '2026-12-04 09:00:00 JST'],
    ['明後日 ゴミ出し', '2026-12-05 09:00:00 JST'],
    ['明々後日 ゴミ出し', '2026-12-06 09:00:00 JST'],
    ['明明後日 ゴミ出し', '2026-12-06 09:00:00 JST'],
    ['2026/12/31 支払い', '2026-12-31 09:00:00 JST'],
    ['2028/2/29 支払い', '2028-02-29 09:00:00 JST'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formatJst(parseReminder(input, sentAt).dueAt), expected, input);
  }
  assert.equal(parseReminder('21:00 ゴミ 出し', sentAt).body, 'ゴミ 出し');
  assert.deepEqual(parseReminder('1分後動作 確認', sentAt), { dueAt: sentAt + 60_000, body: '動作 確認' });
  assert.deepEqual(parseReminder('二時間後ゴミ出し', sentAt), { dueAt: sentAt + 7_200_000, body: 'ゴミ出し' });
  const newYearsEve = Date.parse('2026-12-31T00:30:00+09:00');
  assert.equal(formatJst(parseReminder('明日 ゴミ出し', newYearsEve).dueAt), '2027-01-01 09:00:00 JST');
  assert.equal(formatJst(parseReminder('2026/12/31 支払い', newYearsEve).dueAt), '2026-12-31 09:00:00 JST');
});

test('時刻と日付のエラーを区別し、会話には反応しない', () => {
  for (const input of ['24:00 ゴミ出し', '25:00 ゴミ出し', '29:59 ゴミ出し', '23:60 ゴミ出し']) {
    assert.match(parseReminder(input, sentAt).error, /24時間表記/);
  }
  assert.match(parseReminder('2/30 支払い', sentAt).error, /存在する日付/);
  assert.match(parseReminder('2027/2/29 支払い', sentAt).error, /存在する日付/);
  assert.match(parseReminder('2026/12/3 支払い', sentAt).error, /通知時刻が過ぎています/);
  assert.match(parseReminder('0分後 用件', sentAt).error, /正の整数/);
  assert.match(parseReminder('零時間後 用件', sentAt).error, /正の整数/);
  assert.match(parseReminder('十十時間後 用件', sentAt).error, /正の整数/);
  assert.deepEqual(parseReminder('30m', sentAt), { dueAt: sentAt + 1_800_000, body: '時間になりました。' });
  assert.deepEqual(parseReminder('10', sentAt), { dueAt: sentAt + 10_000, body: '時間になりました。' });
  assert.equal(parseReminder('10秒後動作確認', sentAt).body, '動作確認');
  assert.match(parseReminder('0', sentAt).error, /正の整数/u);
  assert.match(parseReminder('-1', sentAt).error, /正の整数/u);
  assert.equal(parseReminder('21:00', sentAt).body, '時間になりました。');
  assert.equal(parseReminder('明日', sentAt).body, '時間になりました。');
  assert.equal(parseReminder('おはよう', sentAt), null);
  assert.equal(parseReminder('12months later', sentAt), null);
  assert.equal(parseReminder(`30m ${'あ'.repeat(100)}`, sentAt).body.length, 100);
  assert.match(parseReminder(`30m ${'あ'.repeat(101)}`, sentAt).error, /100文字以内/u);
});

test('登録を重複させず、再起動後も取り消しと期限超過の送信ができる', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'reminder-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'reminders.sqlite');
  const before = openReminders(path);
  const replies = [];
  const client = {
    channels: { fetch: async () => ({ type: ChannelType.DM }) },
    rest: { post: async (route, { body }) => replies.push(body) },
  };
  const message = {
    id: '100',
    author: { id: '200', bot: false },
    channel_id: '300',
    content: '一分後カップ麺 @everyone <@999>',
    timestamp: new Date(sentAt).toISOString(),
  };
  await registerMessage(before, client, { ...message, guild_id: '400' });
  await registerMessage(before, client, { ...message, channel_type: ChannelType.GroupDM });
  await registerMessage(before, client, message);
  await registerMessage(before, client, message);
  await registerMessage(before, client, {
    ...message, id: '101', channel_type: ChannelType.DM, content: '30m',
  });
  assert.equal(replies.length, 2);
  assert.match(replies[1].content, /時間になりました。$/u);
  assert.deepEqual(replies[0].allowed_mentions, { parse: [], replied_user: false });
  const customId = replies[1].components[0].components.find(component => component.label === '取り消す').custom_id;
  before.close();

  const after = openReminders(path);
  try {
    const updates = [];
    const rejected = [];
    const button = {
      customId,
      user: { id: '200' },
      channelId: '300',
      message: { content: replies[1].content },
      isButton: () => true,
      isModalSubmit: () => false,
      inGuild: () => false,
      update: async update => updates.push(update),
      reply: async reply => rejected.push(reply),
    };
    await handleReminderInteraction(after, { ...button, user: { id: '999' } }, sentAt);
    await handleReminderInteraction(after, button, sentAt);
    assert.equal(rejected.length, 1);
    assert.deepEqual(updates[0].components, []);

    const now = sentAt + 61_000;
    assert.equal(after.claim(sentAt), undefined);
    const due = after.claim(now);
    assert.equal(due.id, '100');
    assert.equal(after.claim(now), undefined);
    assert.equal(after.cancel('100', '200', '300', now), false);

    const requests = [];
    const rest = { post: async (...request) => requests.push(request) };
    await sendReminder(rest, due, now, now);
    after.finish(due);
    const [[route, { body }]] = requests;
    assert.equal(route, '/channels/300/messages');
    assert.match(body.content, /^<@200> .*遅延/u);
    assert.deepEqual(body.allowed_mentions, { parse: [], users: ['200'] });
    assert.equal(body.enforce_nonce, true);
    assert.equal(after.claim(sentAt + 3_600_000), undefined);
  } finally {
    after.close();
  }
});

test('送信失敗と中断の後に再取得できる', () => {
  const store = openReminders(':memory:');
  try {
    store.add({ id: '100', userId: '200', channelId: '300', body: '用件', dueAt: sentAt });
    const firstAttempt = store.claim(sentAt);
    store.retry(firstAttempt, sentAt);
    assert.equal(store.claim(sentAt + 29_999), undefined);
    const secondAttempt = store.claim(sentAt + 30_000);
    assert.equal(secondAttempt.id, '100');
    assert.equal(store.claim(secondAttempt.leaseUntil - 1), undefined);
    const recovered = store.claim(secondAttempt.leaseUntil);
    store.finish(secondAttempt);
    assert.equal(store.claim(recovered.leaseUntil).id, '100');
  } finally {
    store.close();
  }
});

test('保存から7日経った完了記録とGeminiのIDだけを削除する', t => {
  const directory = mkdtempSync(join(tmpdir(), 'reminder-retention-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'reminders.sqlite');
  const store = openReminders(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  const retention = 7 * 24 * 60 * 60 * 1000;
  const add = id => store.add({ id, userId: '200', channelId: '300', body: '用件', dueAt: sentAt });
  const ids = table => reader.prepare(`SELECT ${table === 'reminders' ? 'id' : 'messageId AS id'} FROM ${table} ORDER BY id`)
    .all().map(({ id }) => id);
  try {
    store.claimGeminiRequest('101', sentAt);
    store.claimGeminiRequest('102', sentAt + 1);
    add('101');
    store.finish(store.claim(sentAt), sentAt);
    add('103');
    store.cancel('103', '200', '300', sentAt);
    add('104');
    add('105');
    store.cancel('105', '200', '300', sentAt + 1);

    store.prune(sentAt + retention - 1);
    assert.deepEqual(ids('reminders'), ['101', '103', '104', '105']);
    assert.deepEqual(ids('gemini_requests'), ['101', '102']);
    store.prune(sentAt + retention);
    assert.deepEqual(ids('reminders'), ['104', '105']);
    assert.deepEqual(ids('gemini_requests'), ['102']);
    assert.equal(store.getEditable('104', '200', '300', sentAt + retention).body, '用件');
  } finally {
    reader.close();
    store.close();
  }
});

test('既存DBの完了記録とGeminiのIDに移行時刻を設定する', t => {
  const directory = mkdtempSync(join(tmpdir(), 'reminder-retention-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'reminders.sqlite');
  const before = openReminders(path);
  before.claimGeminiRequest('101', sentAt);
  before.add({ id: '101', userId: '200', channelId: '300', body: '用件', dueAt: sentAt });
  before.finish(before.claim(sentAt), sentAt);
  before.close();

  const legacy = new DatabaseSync(path);
  legacy.exec('ALTER TABLE reminders DROP COLUMN completedAt; ALTER TABLE gemini_requests DROP COLUMN requestedAt;');
  legacy.close();

  const startedAt = Date.now();
  const after = openReminders(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    after.prune(startedAt);
    const { completedAt } = reader.prepare("SELECT completedAt FROM reminders WHERE id = '101'").get();
    const { requestedAt } = reader.prepare("SELECT requestedAt FROM gemini_requests WHERE messageId = '101'").get();
    assert.ok(completedAt >= startedAt);
    assert.equal(completedAt, requestedAt);
  } finally {
    reader.close();
    after.close();
  }
});

test('Geminiの自由文を即登録し、本人が日時と用件を編集できる', async () => {
  const store = openReminders(':memory:');
  try {
    const now = Date.now();
    const dueAtJst = formatJst(now + 60 * 60_000).replace(' ', 'T').replace(' JST', '+09:00');
    const calls = [];
    const infer = createGeminiParser('test-key', async (url, options) => {
      calls.push({ url, options });
      return Response.json({ candidates: [{ content: { parts: [{
        text: JSON.stringify({ status: 'ok', dueAtJst, body: 'ゴミ出し' }),
      }] } }] });
    });
    const replies = [];
    const edits = [];
    const modals = [];
    const client = { rest: { post: async (route, { body }) => replies.push(body) } };
    const message = {
      id: '100', author: { id: '200' }, channel_id: '300', channel_type: ChannelType.DM,
      timestamp: new Date(now).toISOString(), content: 'ゴミ出しは明日の夜9時に教えて',
    };
    await registerMessage(store, client, { ...message, channel_type: ChannelType.GroupDM }, infer);
    await registerMessage(store, client, { ...message, id: '103', content: '86400' }, infer);
    assert.match(replies.pop().content, /時間になりました。$/u);
    await registerMessage(store, client, { ...message, id: '101', content: '24時間後 使い方を教えて' }, infer);
    assert.equal(calls.length, 0);
    assert.deepEqual(replies.pop().components[0].components.map(component => component.custom_id), ['edit:101', 'cancel:101']);
    await Promise.all([
      registerMessage(store, client, message, infer),
      registerMessage(store, client, message, infer),
    ]);
    await registerMessage(store, client, message, infer);
    assert.equal(calls.length, 1);
    assert.equal(replies.length, 1);
    assert.match(calls[0].url, /gemini-3\.1-flash-lite:generateContent$/);
    const request = JSON.parse(calls[0].options.body);
    assert.equal(request.generationConfig.responseMimeType, 'application/json');
    assert.equal(JSON.parse(request.contents[0].parts[0].text).content, message.content);
    assert.equal(store.getEditable('100', '200', '300', now).body, 'ゴミ出し');
    assert.match(replies[0].content, /にリマインドします。\nゴミ出し$/u);

    const button = {
      customId: replies[0].components[0].components[0].custom_id,
      user: { id: '200' },
      channelId: '300',
      isButton: () => true,
      isModalSubmit: () => false,
      inGuild: () => false,
      showModal: async modal => modals.push(new ModalBuilder(modal).toJSON()),
      reply: async reply => replies.push(reply),
    };
    await handleReminderInteraction(store, { ...button, user: { id: '999' } }, now);
    assert.equal(modals.length, 0);
    await handleReminderInteraction(store, button, now);
    assert.equal(modals[0].custom_id, 'save-edit:100');
    assert.equal(modals[0].components[1].component.value, 'ゴミ出し');
    assert.equal(modals[0].components[1].component.max_length, 100);

    const legacyBody = 'あ'.repeat(101);
    store.add({ id: '102', userId: '200', channelId: '300', dueAt: now + 86_400_000, body: legacyBody });
    await handleReminderInteraction(store, { ...button, customId: 'edit:102' }, now);
    assert.equal(modals[1].components[1].component.value, legacyBody);

    const updatedAt = now + 7_200_000;
    const newDate = formatJst(updatedAt).replace(' JST', '');
    const submission = {
      ...button,
      customId: modals[0].custom_id,
      isButton: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: { getTextInputValue: name => name === 'dueAt' ? newDate : '資源ゴミを出す' },
      update: async edit => edits.push(edit),
    };
    await handleReminderInteraction(store, { ...submission, user: { id: '999' } }, now);
    await handleReminderInteraction(store, {
      ...submission, fields: { getTextInputValue: name => name === 'dueAt' ? '2028-02-30 09:00' : '用件' },
    }, now);
    await handleReminderInteraction(store, {
      ...submission, fields: { getTextInputValue: name => name === 'dueAt' ? newDate : legacyBody },
    }, now);
    assert.match(replies.at(-1), /100文字以内/u);
    assert.equal(edits.length, 0);
    await handleReminderInteraction(store, submission, now);
    assert.equal(edits.length, 1);
    assert.match(edits[0].content, /資源ゴミを出す$/u);
    assert.equal(store.claim(now + 3_600_000), undefined);
    assert.equal(store.claim(updatedAt)?.body, '資源ゴミを出す');
    await handleReminderInteraction(store, submission, updatedAt);
    assert.equal(edits.length, 1);
  } finally {
    store.close();
  }
});

test('Geminiの利用上限と不正な日時を扱う', async () => {
  const limited = createGeminiParser('test-key', async () => new Response(null, { status: 429 }));
  assert.match((await limited('ゴミ出しは明日', sentAt)).error, /利用上限/u);
  const invalid = createGeminiParser('test-key', async () => Response.json({ candidates: [{ content: { parts: [{
    text: JSON.stringify({ status: 'ok', dueAtJst: '2027-02-30T09:00:00+09:00', body: 'ゴミ出し' }),
  }] } }] }));
  assert.match((await invalid('ゴミ出しは明日', sentAt)).error, /確定できません/u);
  const dateOnly = createGeminiParser('test-key', async () => Response.json({ candidates: [{ content: { parts: [{
    text: JSON.stringify({ status: 'ok', dueAtJst: '2026-12-04T21:00:00+09:00', body: '' }),
  }] } }] }));
  assert.deepEqual(await dateOnly('明日の夜9時', sentAt), {
    dueAt: Date.parse('2026-12-04T21:00:00+09:00'),
    body: '時間になりました。',
  });
});

test('Geminiの利用上限と定型入力エラーのDMに書き直し方を載せる', async () => {
  const store = openReminders(':memory:');
  try {
    const replies = [];
    const client = { rest: { post: async (route, { body }) => replies.push(body.content) } };
    const infer = createGeminiParser('test-key', async () => new Response(null, { status: 429 }));
    const message = {
      id: '100', author: { id: '200' }, channel_id: '300', channel_type: ChannelType.DM,
      timestamp: new Date(sentAt).toISOString(), content: 'ゴミ出しは明日',
    };
    await registerMessage(store, client, message, infer);
    await registerMessage(store, client, { ...message, id: '101', content: '25:00 ゴミ出し' }, infer);
    assert.match(replies[0], /^Geminiの利用上限/u);
    assert.match(replies[1], /24時間表記/u);
    for (const reply of replies) {
      assert.match(reply, /時刻か日付を先に書き、用件を書く場合は空白/u);
      assert.match(reply, /`10分後 カップ麺`/u);
      assert.match(reply, /`21:00 ゴミ出し`/u);
      assert.match(reply, /`明日 ゴミ出し`/u);
    }
  } finally {
    store.close();
  }
});

test('定型外のDMをGeminiに渡し、読み取れない場合に例を返信する', async () => {
  const store = openReminders(':memory:');
  try {
    const sentToGemini = [];
    const replies = [];
    const infer = createGeminiParser('test-key', async (url, options) => {
      const body = JSON.parse(options.body);
      sentToGemini.push(JSON.parse(body.contents[0].parts[0].text).content);
      return Response.json({ candidates: [{ content: { parts: [{
        text: JSON.stringify({ status: 'ignore', dueAtJst: '', body: '' }),
      }] } }] });
    });
    const client = { rest: { post: async (route, { body }) => replies.push(body) } };
    const message = {
      id: '100', author: { id: '200' }, channel_id: '300', channel_type: ChannelType.DM,
      timestamp: new Date(sentAt).toISOString(), content: '2026 確認',
    };

    await registerMessage(store, client, message, infer);
    await registerMessage(store, client, { ...message, id: '101', content: 'こんにちは' }, infer);
    await registerMessage(store, client, { ...message, id: '102', content: 'あ'.repeat(101) }, infer);
    await registerMessage(store, client, { ...message, id: '103', content: '　 ' }, infer);
    await registerMessage(store, client, { ...message, id: '104', content: 'あ'.repeat(100) }, infer);
    await registerMessage(store, client, { ...message, id: '105', content: '2026確認' }, infer);
    assert.deepEqual(sentToGemini, ['2026 確認', 'こんにちは', 'あ'.repeat(100), '2026確認']);
    assert.equal(replies.length, 5);
    assert.match(replies[0].content, /日時と用件を読み取れませんでした/u);
    assert.match(replies[0].content, /`YYYY\/MM\/DD 用件`/u);
    assert.match(replies[1].content, /`10分後 カップ麺`/u);
    assert.match(replies[2].content, /100文字以内/u);
    assert.match(replies[4].content, /`YYYY\/MM\/DD 用件`/u);
    assert.equal(store.claim(sentAt + 86_400_000), undefined);
  } finally {
    store.close();
  }
});
