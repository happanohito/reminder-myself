import { ButtonStyle, ChannelType, ComponentType, Routes, TextInputStyle } from 'discord.js';
import { formatInputError, formatJst, MAX_REMINDER_LENGTH, parseJstDateTime, parseReminder } from './parse.js';

const NO_MENTIONS = { parse: [], replied_user: false };
const CONTINUED_TIME = /^(?:正午|(?:朝|夜|昼|午前|午後|夕方|深夜)\s*[0-9０-９一二三四五六七八九十]|[0-9０-９一二三四五六七八九十]+\s*(?:[:：]|時(?:に|[0-9０-９]|半|\s)))/u;
const DURATION_WITH_PARTICLE = /^[0-9一二三四五六七八九十百千]+(?:秒後|分後|時間後)に/u;

function registrationMessage(id, { dueAt, body }) {
  return {
    content: `${formatJst(dueAt)} にリマインドします。\n${body}`,
    components: [{
      type: ComponentType.ActionRow,
      components: [
        { type: ComponentType.Button, custom_id: `edit:${id}`, label: '編集', style: ButtonStyle.Secondary },
        { type: ComponentType.Button, custom_id: `cancel:${id}`, label: '取り消す', style: ButtonStyle.Secondary },
      ],
    }],
  };
}

export async function registerMessage(store, client, message, infer) {
  if (message.guild_id || message.author.bot) return '対象外のメッセージ';

  const content = message.content?.trim();
  if (!content) return '本文がありません';
  const sentAt = Date.parse(message.timestamp);
  let parsed = parseReminder(content, sentAt);
  const useGemini = Boolean(infer && Number.isFinite(sentAt) && !parsed?.error && (
    !parsed || CONTINUED_TIME.test(parsed.body) || DURATION_WITH_PARTICLE.test(content)
  ));
  const { id, channel_id: channelId, author } = message;
  // Discord can omit channel_type on an uncached DM.
  const channelType = message.channel_type ?? (await client.channels.fetch(channelId))?.type;
  if (channelType !== ChannelType.DM) return '1対1のDMではありません';

  const reply = {
    allowed_mentions: NO_MENTIONS,
    message_reference: { message_id: id, fail_if_not_exists: false },
  };
  if ((!parsed || useGemini) && content.length > MAX_REMINDER_LENGTH) {
    parsed = { error: `メッセージが長すぎます。${MAX_REMINDER_LENGTH}文字以内で書き直してください。` };
  } else if (useGemini) {
    if (!store.claimGeminiRequest(id)) return 'このメッセージはGeminiで処理済みです';
    parsed = await infer(content, sentAt).catch(error => {
      console.error('Geminiの応答を取得できませんでした。', error.name);
      return { error: 'Geminiが応答しませんでした。' };
    });
  }

  if (!parsed) {
    reply.content = formatInputError('メッセージから通知の日時と用件を読み取れませんでした。');
  } else if (parsed.error) {
    reply.content = formatInputError(parsed.error);
  } else if (useGemini && parsed.dueAt <= Date.now()) {
    reply.content = formatInputError('通知時刻を過ぎました。未来の日時を指定してください。');
  } else {
    if (!store.add({ id, userId: author.id, channelId, ...parsed })) return 'すでに登録済みです';
    Object.assign(reply, registrationMessage(id, parsed));
  }

  await client.rest.post(Routes.channelMessages(channelId), { body: reply });
  return reply.components ? '保存して登録確認を返信しました' : '入力エラーを返信しました';
}

export async function handleReminderInteraction(store, interaction, now = Date.now()) {
  if (interaction.inGuild()) return;
  if (interaction.isModalSubmit()) {
    await saveEdit(store, interaction, now);
    return;
  }
  if (!interaction.isButton()) return;
  const match = /^(edit|cancel):([0-9]+)$/.exec(interaction.customId);
  if (!match) return;

  const [, action, id] = match;
  const { channelId, user } = interaction;
  if (action === 'edit') {
    const reminder = store.getEditable(id, user.id, channelId, now);
    if (!reminder) {
      await interaction.reply('このリマインダーは編集できません。');
      return;
    }
    await interaction.showModal(editModal(id, reminder));
    return;
  }

  if (store.cancel(id, user.id, channelId, now)) {
    await interaction.update({
      content: `${interaction.message.content}\nリマインダーを取り消しました。`,
      allowedMentions: { parse: [] },
      components: [],
    });
  } else {
    await interaction.reply('このリマインダーは取り消せません。');
  }
}

function editModal(id, { dueAt, body }) {
  return {
    custom_id: `save-edit:${id}`,
    title: 'リマインダーを編集',
    components: [
      {
        type: ComponentType.Label,
        label: '日時（日本時間）',
        description: 'YYYY-MM-DD HH:mm または YYYY-MM-DD HH:mm:ss',
        component: {
          type: ComponentType.TextInput,
          style: TextInputStyle.Short,
          custom_id: 'dueAt',
          value: formatJst(dueAt).replace(' JST', ''),
          max_length: 19,
          required: true,
        },
      },
      {
        type: ComponentType.Label,
        label: '用件',
        description: `${MAX_REMINDER_LENGTH}文字以内`,
        component: {
          type: ComponentType.TextInput,
          style: TextInputStyle.Paragraph,
          custom_id: 'body',
          value: body,
          max_length: Math.max(MAX_REMINDER_LENGTH, body.length),
          required: true,
        },
      },
    ],
  };
}

async function saveEdit(store, interaction, now) {
  const match = /^save-edit:([0-9]+)$/.exec(interaction.customId);
  if (!match) return;
  const [, id] = match;
  const dueAt = parseJstDateTime(interaction.fields.getTextInputValue('dueAt'));
  const body = interaction.fields.getTextInputValue('body').trim();
  if (dueAt === null || dueAt <= now || !body || body.length > MAX_REMINDER_LENGTH) {
    await interaction.reply(`未来の日時を \`YYYY-MM-DD HH:mm\` で指定し、用件を${MAX_REMINDER_LENGTH}文字以内で入力してください。`);
    return;
  }
  if (!store.edit(id, interaction.user.id, interaction.channelId, now, { dueAt, body })) {
    await interaction.reply('このリマインダーは編集できません。');
    return;
  }

  const reply = { ...registrationMessage(id, { dueAt, body }), allowedMentions: { parse: [] } };
  if (interaction.isFromMessage()) await interaction.update(reply);
  else await interaction.reply(reply);
}

export async function sendReminder(rest, reminder, readyAt, now) {
  const { id, channelId, userId, dueAt, body } = reminder;
  const late = dueAt <= readyAt || now - dueAt >= 60_000;
  const delay = late ? `（予定 ${formatJst(dueAt)}・遅延）\n` : '';
  await rest.post(Routes.channelMessages(channelId), {
    body: {
      content: `<@${userId}> ${delay}${body}`,
      allowed_mentions: { parse: [], users: [userId] },
      nonce: `r${id}`,
      enforce_nonce: true,
    },
  });
}
