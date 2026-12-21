import { normalizeReaderToken } from './auth.js';

export class ReaderLinkError extends Error {}

export function parseReaderLoginLink(value) {
  if (typeof value !== 'string' || value.length > 4000) throw new ReaderLinkError('أدخل رابط الدخول لمرة واحدة من بريد Discord.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new ReaderLinkError('أدخل رابط الدخول الكامل، وليس التوكن.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || url.port || url.username || url.password
    || url.hash || /reset|authorize|verify/i.test(url.pathname)) {
    throw new ReaderLinkError('استخدم رابط الدخول لمرة واحدة من Discord. رابط إعادة تعيين كلمة المرور غير مقبول.');
  }
  const values = [...url.searchParams.getAll('token'), ...url.searchParams.getAll('ticket')];
  if (values.length !== 1 || !/^[A-Za-z0-9._~-]{20,3000}$/.test(values[0])) {
    throw new ReaderLinkError('رابط الدخول لا يحتوي على تذكرة واحدة صالحة.');
  }
  return values[0];
}

// Only the ticket goes to this fixed endpoint. Never fetch the submitted URL.
export async function exchangeReaderLoginLink(link, { fetchImpl = fetch } = {}) {
  const ticket = parseReaderLoginLink(link);
  let response;
  try {
    response = await fetchImpl('https://discord.com/api/v10/auth/one-time-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }),
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 429) throw new ReaderLinkError('Discord طلب الانتظار. حاول لاحقًا.');
    const data = await response.json();
    if (data?.captcha_key || data?.captcha_sitekey) throw new ReaderLinkError('Discord يطلب CAPTCHA لهذه المحاولة؛ لم يكتمل الدخول بالرابط.');
    if (data?.mfa) throw new ReaderLinkError('Discord يطلب مصادقة إضافية MFA؛ هذه الخطوة غير مدعومة في الدخول بالرابط.');
    if (data?.required_actions?.length) throw new ReaderLinkError('Discord يطلب إجراءً إضافيًا للحساب. راجع حسابك في التطبيق الرسمي.');
    if (!response.ok) throw new ReaderLinkError('رفض Discord رابط الدخول؛ قد يكون منتهيًا أو مستخدمًا. استخدم رابط دخول جديدًا.');
    if (typeof data?.token !== 'string' || !/^[A-Za-z0-9._-]{20,512}$/.test(data.token)) {
      throw new ReaderLinkError('لم يُرجع Discord جلسة دخول صالحة.');
    }
    return normalizeReaderToken(data.token);
  } catch (error) {
    if (error instanceof ReaderLinkError) throw error;
    throw new ReaderLinkError('تعذر الاتصال بـ Discord أو انتهت مهلة الطلب. حاول لاحقًا.');
  } finally { await response?.body?.cancel().catch(() => {}); }
}
