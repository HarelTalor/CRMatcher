'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitHub } = require('../src/github');

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const DEVICE = { device_code: 'dev', user_code: 'ABCD-1234', expires_in: 900, interval: 5 };
const TOKENS = n => ({ access_token: `ghu_${n}`, refresh_token: `ghr_${n}`, expires_in: 28800, token_type: 'bearer' });

// answers: function (url, fields, options) => Response. Time only moves when the code sleeps.
function setup(answers, session = null) {
  const t = { time: 1e12, calls: [], sleeps: [], saved: [], session, out: [] };
  t.github = createGitHub({
    clientId: 'Iv1.test',
    now: () => t.time,
    sleep: async (ms, signal) => {
      await new Promise(resolve => setImmediate(resolve));
      if (signal.aborted) throw new Error('cancelled');
      t.sleeps.push(ms / 1000);
      t.time += ms;
    },
    fetch: async (url, options) => {
      const fields = Object.fromEntries(new URLSearchParams(options.body));
      t.calls.push({ url, fields, options });
      return answers(url, fields, options, t);
    },
    store: {
      load: () => session,
      save: value => { t.saved.push(value); return true; },
      clear: () => { t.saved.push(null); },
    },
    onSignedOut: message => t.out.push(message),
  });
  return t;
}
const polls = (...list) => url => url.endsWith('/device/code') ? json(DEVICE) : json(list.length > 1 ? list.shift() : list[0]);
const live = (left = 8 * 3600e3, n = 1) => ({ accessToken: `ghu_${n}`, refreshToken: `ghr_${n}`, expiresAt: 1e12 + left });

test('sign-in waits, slows down when asked and saves the tokens', async () => {
  const t = setup(polls({ error: 'authorization_pending' }, { error: 'slow_down', interval: 10 }, { error: 'authorization_pending' }, TOKENS(1)));
  const { userCode, finished } = await t.github.startSignIn();
  assert.equal(userCode, 'ABCD-1234');
  assert.deepEqual(await finished, { saved: true });
  assert.deepEqual(t.sleeps, [5, 5, 10, 10]);
  assert.equal(t.saved[0].refreshToken, 'ghr_1');
  assert.ok(t.github.isSignedIn());
  for (const { fields, url } of t.calls) {
    assert.equal(fields.client_id, 'Iv1.test');
    assert.ok(!('client_secret' in fields));
    assert.ok(!url.includes('?'));
  }
});

for (const [error, text] of [['access_denied', /cancelled on GitHub/], ['expired_token', /expired/], ['device_flow_disabled', /Device Flow/]]) {
  test(`sign-in ends on ${error}`, async () => {
    const t = setup(polls({ error }));
    await assert.rejects((await t.github.startSignIn()).finished, text);
    assert.ok(!t.github.isSignedIn());
  });
}

test('sign-in stops by itself when the code runs out', async () => {
  const t = setup(polls({ error: 'authorization_pending' }));
  await assert.rejects((await t.github.startSignIn()).finished, /expired/);
});

test('a network problem while waiting does not end the sign-in', async () => {
  let n = 0;
  const t = setup(url => { if (url.endsWith('/device/code')) return json(DEVICE); if (n++ === 0) throw new Error('offline'); return json(TOKENS(1)); });
  await (await t.github.startSignIn()).finished;
  assert.ok(t.github.isSignedIn());
});

test('cancel stops the waiting', async () => {
  const t = setup(polls({ error: 'authorization_pending' }));
  const { finished } = await t.github.startSignIn();
  t.github.cancelSignIn();
  await assert.rejects(finished, /cancelled/);
});

test('an old token is renewed once for many calls, and the new refresh token is saved', async () => {
  const t = setup((url, fields, options) => url.includes('access_token') ? json(TOKENS(2))
    : json({ login: options.headers.Authorization }), live(60e3));
  const users = await Promise.all([t.github.getMe(), t.github.getMe(), t.github.getMe()]);
  assert.deepEqual(users.map(user => user.login), Array(3).fill('Bearer ghu_2'));
  const refreshes = t.calls.filter(call => call.url.includes('access_token'));
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0].fields, { client_id: 'Iv1.test', grant_type: 'refresh_token', refresh_token: 'ghr_1' });
  assert.equal(t.saved.at(-1).refreshToken, 'ghr_2');
});

test('a refused token is renewed and the call repeated', async () => {
  const t = setup((url, fields, options) => url.includes('access_token') ? json(TOKENS(2))
    : options.headers.Authorization === 'Bearer ghu_1' ? json({}, 401) : json({ login: 'me' }), live());
  const users = await Promise.all([t.github.getMe(), t.github.getMe()]);
  assert.equal(users[1].login, 'me');
  assert.equal(t.calls.filter(call => call.url.includes('access_token')).length, 1);
});

test('a refused refresh token signs out', async () => {
  const t = setup(() => json({ error: 'bad_refresh_token' }), live(0));
  await assert.rejects(t.github.getMe(), /Sign in again/);
  assert.equal(t.out.length, 1);
  assert.equal(t.saved.at(-1), null);
  assert.ok(!t.github.isSignedIn());
});

test('being offline during a refresh keeps the sign-in', async () => {
  const t = setup(() => { throw new Error('offline'); }, live(0));
  await assert.rejects(t.github.getMe(), /internet/);
  assert.ok(t.github.isSignedIn());
  assert.deepEqual(t.saved, []);
});

test('signing out during a refresh does not bring the sign-in back', async () => {
  let release;
  const t = setup(() => new Promise(resolve => { release = () => resolve(json(TOKENS(2))); }), live(0));
  const me = t.github.getMe();
  await new Promise(resolve => setImmediate(resolve));
  t.github.signOut();
  release();
  await assert.rejects(me);
  assert.deepEqual(t.saved, [null]);
  assert.ok(!t.github.isSignedIn());
});

test('reading uses GET on api.github.com only, and follows pages', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ full_name: `team/p${i}` }));
  const t = setup(url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/user/installations') return json({ installations: [{ id: 1 }, { id: 2, suspended_at: 'x' }] });
    return json({ repositories: searchParams.get('page') === '1' ? many : [{ full_name: 'team/last' }, { full_name: 'team/old', archived: true }] });
  }, live());
  const projects = await t.github.getProjects();
  assert.equal(projects.length, 101);
  assert.ok(!projects.includes('team/old'));
  for (const { url, options } of t.calls) {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(options.method, 'GET');
  }
});

test('odd project names and numbers are refused before any request', async () => {
  const t = setup(() => json([]), live());
  for (const name of ['a/b/../../user', '../x', 'a/..', 'a/b?x', 'a', '', null, {}]) await assert.rejects(t.github.getPulls(name));
  for (const number of [0, -1, 1.5, '1', '1/../..', null]) await assert.rejects(t.github.getReviews('a/b', number));
  assert.equal(t.calls.length, 0);
  await t.github.getPulls('a/b.c-d_e');
});

test('errors from GitHub become clear messages', async () => {
  for (const [status, headers, text] of [[404, {}, /still installed/], [403, { 'x-ratelimit-remaining': '0' }, /limiting/], [500, {}, /\(500\)/]]) {
    const t = setup(() => json({}, status, headers), live());
    await assert.rejects(t.github.getPulls('a/b'), text);
    assert.ok(t.github.isSignedIn());
  }
});
