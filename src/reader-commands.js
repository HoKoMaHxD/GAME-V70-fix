import { SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { canConfigurePermissions } from './permissions.js';
import { randomUUID } from 'node:crypto';
import { exchangeReaderLoginLink, parseReaderLoginLink, ReaderLinkError } from './reader-link-login.js';
import { ReaderUpdateError } from './reader-runtime.js';

const MODAL = 'reader-link-update:';
const LEGACY_MODAL = 'reader-token-update:';

function takeSubmittedLink(interaction) {
  let value;
  try { value = interaction.fields?.getTextInputValue('login-link'); } catch { /* Invalid or legacy form. */ }
  const seen = new WeakSet();
  const scrub = item => {
    if (!item || typeof item !== 'object' || seen.has(item)) return;
    seen.add(item);
    // SDK components expose getters backed by .data; plain fields hold .value.
    if (Object.hasOwn(item, 'value')) delete item.value;
    if (item.data) scrub(item.data);
    if (item.component) scrub(item.component);
    if (Array.isArray(item.components)) item.components.forEach(scrub);
  };
  for (const field of interaction.fields?.fields?.values?.() || []) scrub(field);
  for (const component of interaction.components || []) scrub(component);
  for (const component of interaction.fields?.components || []) scrub(component);
  return value;
}

export function buildReaderCommand() {
  return new SlashCommandBuilder().setName('تحديث').setDescription('تحديث إعدادات اتصال القارئ')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName('التوكن').setDescription('تحديث القارئ برابط الدخول لمرة واحدة وفحصه وحفظه'));
}

export function createReaderHandler({ config, readerRuntime, readerLinkExchange = exchangeReaderLoginLink, readerLoginClock = Date.now }) {
  const sessions = new Map(), attempts = new Map();
  let busy = false;
  return async interaction => {
    const command = interaction.isChatInputCommand?.() && interaction.commandName === 'تحديث';
    const legacy = interaction.isModalSubmit?.() && interaction.customId?.startsWith(LEGACY_MODAL);
    const modal = interaction.isModalSubmit?.() && (interaction.customId?.startsWith(MODAL) || legacy);
    if (!command && !modal) return false;
    let link = modal ? takeSubmittedLink(interaction) : undefined;
    const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!canConfigurePermissions(interaction, config)) {
      await reply('هذا الأمر لمالك سيرفر الكلان أو من لديه صلاحية Administrator فقط.'); return true;
    }
    if (!readerRuntime || config.mode !== 'selfbot') {
      await reply('تحديث توكن القارئ متاح في وضع selfbot فقط.'); return true;
    }
    if (legacy) { await reply('تغيرت طريقة الدخول. افتح /تحديث التوكن وأدخل رابط الدخول لمرة واحدة.'); return true; }
    const owner = interaction.user.id, now = readerLoginClock();
    for (const [key, item] of sessions) if (item.expires <= now) sessions.delete(key);
    for (const [key, item] of attempts) if (item.expires <= now) attempts.delete(key);
    if (busy || readerRuntime.pending) { await reply('تحديث القارئ قيد التنفيذ. انتظر اكتمال المحاولة.'); return true; }
    if (readerRuntime.available && !readerRuntime.available()) { await reply('تحديث القارئ غير متاح أثناء إيقاف الخدمة أو الريست الشامل.'); return true; }
    if (command) {
      if (interaction.options.getSubcommand() !== 'التوكن') return true;
      if (sessions.size >= 1000 && !sessions.has(owner)) { await reply('الخدمة مشغولة. حاول لاحقًا.'); return true; }
      const session = { id: `${MODAL}${owner}:${randomUUID()}`, guild: interaction.guildId, channel: interaction.channelId, expires: now + 600_000 };
      sessions.set(owner, session);
      await interaction.showModal(new ModalBuilder().setCustomId(session.id).setTitle('تحديث القارئ برابط الدخول')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('login-link')
          .setLabel('رابط دخول حساب القارئ لمرة واحدة').setPlaceholder('رابط الدخول من بريد Discord، وليس إعادة تعيين كلمة المرور')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000))));
      return true;
    }
    const session = sessions.get(owner);
    if (!session || session.id !== interaction.customId || session.guild !== interaction.guildId || session.channel !== interaction.channelId) {
      await reply('انتهت النافذة أو ليست لك. افتح /تحديث التوكن من حسابك مجددًا.'); return true;
    }
    sessions.delete(owner);
    try { parseReaderLoginLink(link); }
    catch { await reply('أدخل رابط دخول لمرة واحدة صالحًا من Discord؛ لا يُقبل التوكن أو رابط إعادة تعيين كلمة المرور.'); return true; }
    let attempt = attempts.get(owner);
    if (!attempt) {
      if (attempts.size >= 1000) { await reply('الخدمة مشغولة. حاول لاحقًا.'); return true; }
      attempt = { count: 0, expires: now + 900_000 }; attempts.set(owner, attempt);
    }
    if (attempt.count >= 5) { await reply('وصلت لحد محاولات الدخول. انتظر 15 دقيقة قبل المحاولة مجددًا.'); return true; }
    attempt.count++; busy = true;
    let token, updated = false;
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      token = await readerLinkExchange(link);
      link = undefined;
      await readerRuntime.update(token, { actorId: owner, operationId: interaction.id });
      updated = true; sessions.clear();
      await interaction.editReply({ content: '✅ تم توصيل القارئ الجديد وحفظ الجلسة مشفّرة. يجري التحقق من الأعضاء بشكل مستقل؛ تابع /حالة_البوت لمعرفة حالة الاحتساب. لا تحتاج ريستارت Render.' });
    } catch (error) {
      // Never echo the token or arbitrary SDK/database error details to Discord.
      const content = updated ? '✅ تم تحديث القارئ، لكن تعذر تأكيد الرسالة. راجع /حالة_البوت.'
        : error instanceof ReaderLinkError ? `❌ ${error.message} لم يُستبدل القارئ الحالي.`
        : error instanceof ReaderUpdateError ? `❌ ${error.message}`
        : '❌ تعذر إكمال تحديث القارئ. راجع /حالة_البوت ثم حاول مجددًا.';
      await interaction.editReply({ content }).catch(() => {});
    } finally { token = undefined; link = undefined; busy = false; }
    return true;
  };
}
