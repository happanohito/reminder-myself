const JST_OFFSET = 9 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const DURATION_UNIT_MS = { s: 1_000, 秒: 1_000, m: 60_000, 分: 60_000, 時間: 3_600_000 };
export const MAX_REMINDER_LENGTH = 100;
export const DEFAULT_REMINDER_BODY = '時間になりました。';
const INPUT_GUIDE = [
  '**送り直し方**',
  '時刻か日付を先に書き、用件を書く場合は空白を入れて続けてください。',
  '- 何秒後なら `10`、`10s`、`10秒後 動作確認`',
  '- 何分後・何時間後なら `10分後 カップ麺` や `2時間後 買い物`',
  '- 時刻を指定するなら `21:00 ゴミ出し`',
  '- 日付を指定するなら `明日 ゴミ出し` や `12/10 支払い`（午前9時に通知）',
  '- 年も指定するなら `YYYY/MM/DD 用件` の形で、月と日まで書いてください。',
  '`秒後`・`分後`・`時間後` の直後は、空白なしでも送れます。',
  `日時だけ送ると「${DEFAULT_REMINDER_BODY}」と通知します。`,
].join('\n');
const KANJI_DIGITS = '〇一二三四五六七八九';
const DAYS_AHEAD = new Map([
  ['明日', 1],
  ['明後日', 2],
  ['明々後日', 3],
  ['明明後日', 3],
]);

function parseAmount(text) {
  if (/^[0-9]+$/u.test(text)) return Number(text);
  if (text === '〇' || text === '零') return 0;

  const match = /^(?:([一二三四五六七八九]?)千)?(?:([一二三四五六七八九]?)百)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/u.exec(text);
  if (!match) return NaN;

  const [, thousands, hundreds, tens, ones] = match;
  const placeValue = (digit, unit) => {
    if (digit === undefined) return 0;
    return (digit === '' ? 1 : KANJI_DIGITS.indexOf(digit)) * unit;
  };
  return placeValue(thousands, 1000) + placeValue(hundreds, 100)
    + placeValue(tens, 10) + placeValue(ones, 1);
}

export function formatJst(timestamp) {
  return new Date(timestamp + JST_OFFSET).toISOString().slice(0, 19).replace('T', ' ') + ' JST';
}

export function parseJstDateTime(input) {
  const match = /^([0-9]{4}-[0-9]{2}-[0-9]{2})[ T]([0-9]{2}:[0-9]{2})(?::([0-9]{2}))?$/u
    .exec(input.trim().replaceAll('/', '-'));
  if (!match) return null;

  const [, date, time, seconds = '00'] = match;
  const dueAt = Date.parse(`${date}T${time}:${seconds}+09:00`);
  if (!Number.isFinite(dueAt) || formatJst(dueAt) !== `${date} ${time}:${seconds} JST`) return null;
  return dueAt;
}

function calendarAtNine(year, month, day) {
  const date = new Date(0);
  date.setUTCHours(9);
  date.setUTCFullYear(year, month, day);
  if (year < 1 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return null;
  }
  return date.getTime() - JST_OFFSET;
}

export function parseReminder(input, sentAt) {
  if (!Number.isFinite(sentAt)) return null;

  const trimmed = input.trim();
  const [token] = trimmed.split(/\s+/u, 1);
  const shortDuration = /^(?<amount>[0-9]+)(?<unit>m|s|秒)$/u.exec(token);
  const japaneseDuration = /^(?<amount>[0-9]+|[〇零一二三四五六七八九十百千]+)(?<unit>時間|分|秒)後/u.exec(trimmed);
  const bareSeconds = /^(?<amount>-?[0-9]+)$/u.exec(trimmed);
  const duration = shortDuration ?? japaneseDuration ?? bareSeconds;
  const clock = /^([0-9]+):([0-9]+)$/u.exec(token);
  const calendar = /^(?:([0-9]{4})\/)?([0-9]+)\/([0-9]+)$/u.exec(token);
  const daysAhead = DAYS_AHEAD.get(token);
  if (!duration && !clock && !calendar && daysAhead === undefined) return null;

  const now = new Date(sentAt + JST_OFFSET);
  const year = now.getUTCFullYear();
  let dueAt;

  if (duration) {
    const { amount, unit = '秒' } = duration.groups;
    const count = parseAmount(amount);
    dueAt = sentAt + count * DURATION_UNIT_MS[unit];
    if (!Number.isSafeInteger(count) || count < 1 || dueAt + JST_OFFSET >= Date.UTC(10_000, 0, 1)) {
      return { error: '秒数・分数・時間数は、指定できる範囲の正の整数で入力してください。' };
    }
  } else if (clock) {
    const [, hour, minute] = clock;
    if (hour.length !== 2 || minute.length !== 2 || Number(hour) > 23 || Number(minute) > 59) {
      return { error: '時刻は `00:00`〜`23:59` の24時間表記で入力してください。深夜1時の例は `01:00 ゴミ出し` です。' };
    }
    dueAt = Date.UTC(year, now.getUTCMonth(), now.getUTCDate(), Number(hour), Number(minute)) - JST_OFFSET;
    if (dueAt <= sentAt) dueAt += DAY;
  } else if (daysAhead !== undefined) {
    dueAt = now.setUTCHours(9, 0, 0, 0) + daysAhead * DAY - JST_OFFSET;
  } else {
    const [, specifiedYear, monthText, dayText] = calendar;
    const month = Number(monthText) - 1;
    const day = Number(dayText);
    if (specifiedYear !== undefined) {
      dueAt = calendarAtNine(Number(specifiedYear), month, day);
      if (dueAt === null) return { error: '存在する日付を入力してください。' };
      if (dueAt <= sentAt) return { error: '通知時刻が過ぎています。未来の日付を入力してください。' };
    } else if (calendarAtNine(2000, month, day) === null) {
      return { error: '存在する日付を入力してください。' };
    } else {
      for (let candidate = year; ; candidate += 1) {
        dueAt = calendarAtNine(candidate, month, day);
        if (dueAt !== null && dueAt > sentAt) break;
      }
    }
  }

  const timeLength = duration ? duration[0].length : token.length;
  const body = trimmed.slice(timeLength).trim() || DEFAULT_REMINDER_BODY;
  if (body.length > MAX_REMINDER_LENGTH) return { error: `用件を${MAX_REMINDER_LENGTH}文字以内にしてください。` };
  return { dueAt, body };
}

export function formatInputError(error) {
  return `${error}\n\n${INPUT_GUIDE}`;
}
