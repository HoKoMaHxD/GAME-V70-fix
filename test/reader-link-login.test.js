import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReaderLoginLink, exchangeReaderLoginLink, ReaderLinkError } from '../src/reader-link-login.js';

const ticket = 'synthetic_one_time_ticket_123456789', token = 'synthetic_account_token_123456789';
const link = `https://discord.com/login?token=${ticket}`;
test('direct login sends only a ticket to fixed Discord endpoint without requesting email', async () => {
  const calls = [];
  assert.equal(await exchangeReaderLoginLink(link, { fetchImpl: async (url, options) => {
    calls.push({ url, options }); return Response.json({ token });
  } }), token);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://discord.com/api/v10/auth/one-time-login');
  assert.deepEqual(JSON.parse(calls[0].options.body), { ticket });
  assert.equal(calls[0].options.redirect, 'error'); assert.equal(calls[0].options.headers.Authorization, undefined);
});
test('parser accepts one-time login query and rejects reset links and raw credentials', () => {
  assert.equal(parseReaderLoginLink(link), ticket);
  assert.equal(parseReaderLoginLink(`https://discord.com/login?ticket=${ticket}`), ticket);
  for (const value of [undefined, token, `http://discord.com/login?token=${ticket}`, `https://other.example/?token=${ticket}`,
    `https://discord.com/reset#token=${ticket}`, `https://discord.com/reset?token=${ticket}`, `${link}&ticket=${ticket}`,
    `https://user@discord.com/login?token=${ticket}`, `${link}#fragment`, 'https://discord.com/login?token=short']) {
    assert.throws(() => parseReaderLoginLink(value), ReaderLinkError);
  }
});
for (const [name, body, status, message] of [
  ['CAPTCHA', { captcha_key: ['upstream_secret'] }, 400, /CAPTCHA/],
  ['MFA', { mfa: true }, 200, /MFA/],
  ['account action', { required_actions: ['upstream_secret'] }, 200, /إضافيًا/],
  ['rate limit', {}, 429, /الانتظار/],
  ['used or invalid ticket', { message: 'upstream_secret' }, 400, /رفض/],
  ['missing token', {}, 200, /جلسة/],
]) test(`exchange stops safely on ${name}`, async () => {
  await assert.rejects(exchangeReaderLoginLink(link, { fetchImpl: async () => Response.json(body, { status }) }), error =>
    error instanceof ReaderLinkError && message.test(error.message) && !error.message.includes('upstream_secret'));
});
test('network failures do not expose submitted links or credentials', async () => {
  await assert.rejects(exchangeReaderLoginLink(link, { fetchImpl: async () => { throw new Error(`${link} ${token}`); } }),
    error => error instanceof ReaderLinkError && !error.message.includes(link) && !error.message.includes(token));
});
