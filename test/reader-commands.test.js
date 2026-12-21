import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildReaderCommand, createReaderHandler } from '../src/reader-commands.js';
import { createHandler, buildCommands } from '../src/commands.js';
import { ReaderLinkError } from '../src/reader-link-login.js';
import { ReaderUpdateError } from '../src/reader-runtime.js';

const config = { clanGuildId: '100000000000000001', mode: 'selfbot' }, user = '100000000000000010';
const token = 'synthetic_reader_token_123456789', link = 'https://discord.com/login?token=synthetic_login_ticket_123456789';
function interaction({ modal = false, admin = true, guildId = config.clanGuildId, owner = user,
  customId = '', value = link, channelId = '100000000000000020' } = {}) {
  const replies = [], modals = [], field = { type: 4, customId: 'login-link', value };
  return { replies, modals, guildId, channelId, guild: { ownerId: '100000000000000999' }, id: '100000000000000002', user: { id: owner },
    memberPermissions: { has: permission => admin && permission === PermissionFlagsBits.Administrator },
    isChatInputCommand: () => !modal, isModalSubmit: () => modal, commandName: 'تحديث',
    options: { getSubcommand: () => 'التوكن' }, customId,
    fields: { fields: new Map([['login-link', field]]), getTextInputValue: () => field.value },
    components: [{ components: [{ data: { value } }] }],
    reply: async p => replies.push(p), deferReply: async p => replies.push(p), editReply: async p => replies.push(p),
    showModal: async p => modals.push(p.toJSON()) };
}
async function open(handler, options) {
  const command = interaction(options); await handler(command);
  assert.equal(command.modals.length, 1); return command.modals[0].custom_id;
}
function setup(extra = {}) {
  const updates = [], exchanges = [];
  const handler = createReaderHandler({ config, readerRuntime: { update: async (...args) => updates.push(args) },
    readerLinkExchange: async value => { exchanges.push(value); return token; }, ...extra });
  return { handler, updates, exchanges };
}
test('slash command remains /تحديث التوكن with no public credential option', () => {
  const c = buildReaderCommand().toJSON(); assert.equal(c.name, 'تحديث'); assert.equal(c.options[0].name, 'التوكن');
  assert.equal(c.options[0].type, 1); assert.equal(c.options[0].options.length, 0);
  assert.equal(c.default_member_permissions, String(PermissionFlagsBits.Administrator));
  assert.equal(buildCommands().filter(c => c.name === 'تحديث').length, 1);
});
test('administrator pastes link directly; exchange precedes runtime update and private confirmation', async () => {
  const { handler, updates, exchanges } = setup();
  const command = interaction(); await handler(command); const modal = command.modals[0];
  assert.equal(modal.components[0].components[0].custom_id, 'login-link');
  assert.equal(modal.components[0].components[0].max_length, 4000);
  assert.ok(!JSON.stringify(modal).includes(link));
  const submit = interaction({ modal: true, customId: modal.custom_id }); await handler(submit);
  assert.deepEqual(exchanges, [link]); assert.equal(updates[0][0], token);
  assert.deepEqual(updates[0][1], { actorId: user, operationId: submit.id });
  assert.equal(submit.replies[0].flags, MessageFlags.Ephemeral); assert.match(submit.replies[1].content, /✅/);
  assert.equal(submit.fields.fields.get('login-link').value, undefined);
  assert.equal(submit.components[0].components[0].data.value, undefined);
  for (const secret of [token, link]) assert.ok(!JSON.stringify(submit.replies).includes(secret));
});
test('authorization, owner and channel are rechecked at submission', async () => {
  const { handler, updates, exchanges } = setup(), customId = await open(handler);
  for (const patch of [{ admin: false }, { guildId: '100000000000000003' }, { owner: '100000000000000011' }, { channelId: '100000000000000004' }]) {
    const i = interaction({ modal: true, customId, ...patch }); await handler(i);
    assert.equal(i.replies[0].flags, MessageFlags.Ephemeral);
    assert.equal(i.fields.fields.get('login-link').value, undefined);
  }
  assert.equal(updates.length, 0); assert.equal(exchanges.length, 0);
});
test('invalid, expired and replaced modals never exchange credentials', async () => {
  let clock = 1000; const { handler, exchanges } = setup({ readerLoginClock: () => clock });
  const stale = await open(handler), fresh = await open(handler);
  await handler(interaction({ modal: true, customId: stale }));
  clock += 600001; await handler(interaction({ modal: true, customId: fresh }));
  for (const value of [token, 'https://discord.com/reset#token=synthetic_login_ticket_123456789']) {
    await handler(interaction({ modal: true, customId: await open(handler), value }));
  }
  await handler(interaction({ modal: true, customId: `reader-token-update:${user}` }));
  assert.equal(exchanges.length, 0);
});
test('SDK errors never expose submitted links or issued tokens', async () => {
  const { handler } = setup({ readerRuntime: { update: async () => { throw new Error(`${token} ${link}`); } } });
  const i = interaction({ modal: true, customId: await open(handler) }); await handler(i);
  assert.ok(!JSON.stringify(i.replies).includes(token)); assert.ok(!JSON.stringify(i.replies).includes(link));
  assert.match(i.replies[1].content, /❌/);
});
test('additional verification prevents runtime update and preserves current reader', async () => {
  const { handler, updates } = setup({ readerLinkExchange: async () => { throw new ReaderLinkError('CAPTCHA مطلوب'); } });
  const i = interaction({ modal: true, customId: await open(handler) }); await handler(i);
  assert.equal(updates.length, 0); assert.match(i.replies[1].content, /CAPTCHA/);
});
test('shared update is serialized and success invalidates all previous modals', async () => {
  let resolve; const updates = [];
  const { handler } = setup({ readerLinkExchange: () => new Promise(r => resolve = r), readerRuntime: { update: async value => updates.push(value) } });
  const first = await open(handler), otherOwner = '100000000000000011';
  const second = await open(handler, { owner: otherOwner });
  const pending = handler(interaction({ modal: true, customId: first })); await Promise.resolve();
  const replay = interaction({ modal: true, customId: first }); await handler(replay); assert.match(replay.replies[0].content, /قيد التنفيذ/);
  const other = interaction({ modal: true, customId: second, owner: otherOwner }); await handler(other); assert.match(other.replies[0].content, /قيد التنفيذ/);
  resolve(token); await pending;
  await handler(interaction({ modal: true, customId: second, owner: otherOwner })); assert.deepEqual(updates, [token]);
});
test('five attempts per administrator survive reopening then expire', async () => {
  let count = 0, clock = 1000;
  const { handler } = setup({ readerLoginClock: () => clock, readerLinkExchange: async () => { count++; throw new ReaderLinkError('رابط منتهي'); } });
  for (let n = 0; n < 6; n++) await handler(interaction({ modal: true, customId: await open(handler) }));
  assert.equal(count, 5); clock += 900001;
  await handler(interaction({ modal: true, customId: await open(handler) })); assert.equal(count, 6);
});
test('unavailable runtime never consumes a login link', async () => {
  const { handler, exchanges } = setup({ readerRuntime: { available: () => false } });
  const i = interaction(); await handler(i); assert.equal(i.modals.length, 0); assert.equal(exchanges.length, 0);
});
test('main handler routes recovery command while accounting is paused or blocked', async () => {
  const handler = createHandler({ config, service: { paused: true, blocked: true }, readerRuntime: { update: async () => {} } });
  const i = interaction(); await handler(i); assert.equal(i.modals.length, 1);
});

for (const code of ['AUTHENTICATION_FAILED', 'LOGIN_TIMEOUT', 'READER_SAVE_FAILED', 'READER_SAVED_NOT_ACTIVE']) {
  test(`runtime failure ${code} gets its own message instead of a guild requirement`, async () => {
    const error = new ReaderUpdateError(code);
    const { handler } = setup({ readerRuntime: { update: async () => { throw error; } } });
    const i = interaction({ modal: true, customId: await open(handler) }); await handler(i);
    assert.equal(i.replies[1].content, `❌ ${error.message}`);
    assert.ok(!i.replies[1].content.includes('موجود في أرينا'));
  });
}
