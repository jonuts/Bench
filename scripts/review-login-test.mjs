// The App Review login: one demo account that signs in with a fixed code and
// no email, so Apple's reviewer can get in. Off unless REVIEW_EMAIL and
// REVIEW_CODE are both set. Runs in plain Node (no wrangler):
//   node scripts/review-login-test.mjs

import { bench, finish, ok } from './lib/in-process.mjs';

const REVIEW = { REVIEW_EMAIL: 'Review@Example.com', REVIEW_CODE: '482913' };
const MAIL = { RESEND_API_KEY: 'test', EMAIL_FROM: 'Bench <bench@example.com>' };

// Count the emails Bench tries to send; none really leave.
const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://api.resend.com/')) { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
  throw new Error('unexpected fetch to ' + url);
};
const codeFrom = (mail) => mail.subject.match(/\d{6}/)[0];

// A Bench with an owner and the demo account as a member of nothing special:
// both are ordinary accounts made the ordinary way.
async function seeded(env) {
  const b = bench({ ...MAIL, ...env });
  await b.call('POST', '/api/setup/code', { email: 'owner@example.com' });
  let r = await b.call('POST', '/api/setup', { name: 'Owner', email: 'owner@example.com', code: codeFrom(sent.at(-1)), workspace_name: 'Home' });
  if (r.status !== 200) throw new Error('setup failed: ' + JSON.stringify(r.body));
  await b.call('POST', '/api/signup/code', { email: 'review@example.com' });
  r = await b.call('POST', '/api/signup', { name: 'App Review', email: 'review@example.com', code: codeFrom(sent.at(-1)), workspace_name: 'Demo' });
  if (r.status !== 200) throw new Error('signup failed: ' + JSON.stringify(r.body));
  sent.length = 0;
  return b;
}

console.log('With REVIEW_EMAIL and REVIEW_CODE set');
{
  const b = await seeded(REVIEW);
  let r = await b.call('POST', '/api/login/code', { email: 'review@example.com' });
  ok(r.status === 200 && r.body.sent === true, 'asking for a code answers like any other email');
  ok(sent.length === 0, 'no email is sent to the demo address');
  ok(!('dev_code' in r.body), 'the reply does not contain the code');

  r = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: '000000' });
  ok(r.status === 400, 'a wrong code is refused');

  r = await b.call('POST', '/api/login/verify', { email: ' Review@example.com ', code: '482913' });
  ok(r.status === 200 && r.body.user?.email === 'review@example.com', 'the fixed code signs the demo account in');
  ok(/bench_sid=/.test(r.cookie), 'and sets a session');
  const me = await b.call('GET', '/api/session', null, r.cookie);
  ok(me.body.user?.name === 'App Review', 'the session is the demo account');

  r = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: '482913' });
  ok(r.status === 200, 'the fixed code works a second time (the reviewer may sign in again)');

  await b.call('POST', '/api/login/code', { email: 'owner@example.com' });
  ok(sent.length === 1, 'other accounts still get their code by email');
  r = await b.call('POST', '/api/login/verify', { email: 'owner@example.com', code: '482913' });
  ok(r.status === 400, 'the fixed code does not open any other account');
  r = await b.call('POST', '/api/login/verify', { email: 'owner@example.com', code: codeFrom(sent.at(-1)) });
  ok(r.status === 200, 'and their emailed code still works');
}

console.log('Guessing the fixed code');
{
  const b = await seeded(REVIEW);
  let last;
  for (let i = 0; i < 25; i++) last = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: String(100000 + i) });
  ok(last.status === 429, 'wrong guesses run into the daily limit for that email');
  const r = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: '482913' });
  ok(r.status === 429, 'and once over the limit even the right code waits');
}

console.log('The fixed code is for signing in only');
{
  const b = bench({ ...MAIL, ...REVIEW });
  await b.call('POST', '/api/setup/code', { email: 'review@example.com' });
  ok(sent.length === 1, 'setting up a new Bench with that address still emails a real code');
  const r = await b.call('POST', '/api/setup', { name: 'X', email: 'review@example.com', code: '482913', workspace_name: 'X' });
  ok(r.status === 400, 'and the fixed code cannot create the first account');
  sent.length = 0;
}

console.log('Never for an administrator');
{
  const b = await seeded({ ...REVIEW, ADMIN_EMAILS: 'someone@example.com, review@example.com' });
  let r = await b.call('POST', '/api/login/code', { email: 'review@example.com' });
  ok(sent.length === 1, 'if the demo address is also an admin address, it gets an emailed code like anyone');
  r = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: '482913' });
  ok(r.status === 400, 'and the fixed code does nothing');
  sent.length = 0;
}

console.log('Switched off');
for (const [what, env] of [
  ['neither secret is set', {}],
  ['only the email is set', { REVIEW_EMAIL: 'review@example.com' }],
  ['only the code is set', { REVIEW_CODE: '482913' }],
  ['the code is shorter than six digits', { REVIEW_EMAIL: 'review@example.com', REVIEW_CODE: '1234' }],
]) {
  const b = await seeded(env);
  let r = await b.call('POST', '/api/login/code', { email: 'review@example.com' });
  ok(sent.length === 1, `when ${what}, the demo address gets an emailed code like anyone`);
  r = await b.call('POST', '/api/login/verify', { email: 'review@example.com', code: env.REVIEW_CODE || '482913' });
  ok(r.status === 400, `when ${what}, the fixed code does nothing`);
  sent.length = 0;
}

finish();
