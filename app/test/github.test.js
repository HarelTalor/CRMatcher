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
  assert.ok(!projects.some(item => item.name === 'team/old'));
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

// ---------- Take review and Release ----------

const person = (login, type = 'User') => ({ login, type, avatar_url: '' });
const TARGET = 'https://api.github.com/repos/team/app/pulls/7/requested_reviewers';

// A small GitHub with one pull request. options: requested, reviews, state, author, permission, write(method, state) => Response
function setupPull(options = {}) {
  const g = { requested: [], reviews: [], state: 'open', author: 'noa', permission: 'write', ...options };
  const item = () => ({ number: 7, title: 'T', user: person(g.author), state: g.state, requested_reviewers: g.requested.map(name => person(name)) });
  const t = setup((url, fields, { method, body }) => {
    const { pathname } = new URL(url);
    if (url.includes('access_token')) return json(TOKENS(2));
    if (method !== 'GET') {
      if (method === 'PUT') return json({}, 201);
      if (g.write) return g.write(method, g, item);
      const names = JSON.parse(body).reviewers;
      g.requested = method === 'POST' ? [...g.requested, ...names] : g.requested.filter(name => !names.includes(name));
      return json(item(), method === 'POST' ? 201 : 200);
    }
    if (g.readFails?.(t)) throw new Error('offline');
    if (pathname === '/user') return json({ login: 'me' });
    if (pathname === '/user/installations') return json({ installations: [{ id: 1, account: { login: 'Team' }, permissions: { pull_requests: g.permission, single_file: 'write' } }] });
    if (pathname === '/repos/team/app/pulls') return json([item()]);
    if (pathname === '/repos/team/app/pulls/7') return json(item());
    if (pathname === '/repos/team/app/pulls/7/reviews') return json(g.reviews.map(([login, state, type]) => ({ user: person(login, type), state })));
    if (pathname === '/repos/team/app') return json({ permissions: { admin: g.admin } });
    if (pathname === '/repos/team/app/collaborators') return json([{ ...person('me'), permissions: { admin: g.admin, push: true } }]);
    if (pathname.includes('/contents/')) return json({}, 404);
    return json([]);
  }, live());
  t.g = g;
  t.writes = () => t.calls.filter(call => call.options.method !== 'GET' && !call.url.includes('/login/'));
  t.open = async () => { await t.github.getMe(); await t.github.getPulls('team/app'); return t; };
  return t;
}

test('taking and releasing send only your own username, to one address, once', async () => {
  const t = await setupPull({ requested: ['dan'] }).open();
  const taken = await t.github.takeReview(7);
  assert.deepEqual([taken.changed, taken.message, taken.pull.requested.map(user => user.login)], [true, '', ['dan', 'me']]);
  const released = await t.github.releaseReview(7);
  assert.deepEqual([released.changed, released.message, released.pull.requested.map(user => user.login)], [true, '', ['dan']]);
  assert.deepEqual(t.writes().map(({ url, options }) => [options.method, url, options.body, options.redirect]),
    ['POST', 'DELETE'].map(method => [method, TARGET, '{"reviewers":["me"]}', 'error']));
});

test('no call can change anything else on GitHub', async () => {
  const t = await setupPull().open();
  const { github } = t;
  const odd = ['team/app', '7', 7.5, 0, -7, null, undefined, {}, [7], 8, '7/../../..', { number: 7 }];
  for (const value of odd) {
    await assert.rejects(github.takeReview(value));
    await assert.rejects(github.releaseReview(value));
    await assert.rejects(github.saveTeam(value));
  }
  // Nor a team leader who did not open the Team screen, and nobody else at all
  await assert.rejects(github.getPeople(), /team leader/);
  await assert.rejects(github.saveTeam({ me: 'senior' }), /Open the team/);
  t.g.admin = true;
  await github.getPeople();
  for (const value of [...odd.filter(value => String(value) !== '[object Object]'), { stranger: 'senior' }, { me: 'boss' }, { me: { level: 'senior' } }, { '../../x': 'senior' }]) {
    await assert.rejects(github.saveTeam(value, true));
  }
  t.g.admin = false;
  assert.equal((await github.saveTeam({ me: 'senior' }, true, 'other/project')).saved, false);
  assert.deepEqual(t.writes(), []);
  // Extra values, such as another person or project, are ignored
  await github.takeReview(7, 'someone', 'other/project');
  await github.releaseReview(7, 'someone', 'other/project');
  for (const name of Object.keys(github)) {
    if (['startSignIn', 'cancelSignIn', 'signOut', 'takeReview', 'releaseReview', 'saveTeam'].includes(name)) continue;
    await Promise.resolve(github[name]('team/app', 7)).catch(() => {});
  }
  assert.deepEqual(t.writes().map(({ url, options }) => `${options.method} ${url} ${options.body}`),
    ['POST', 'DELETE'].map(method => `${method} ${TARGET} {"reviewers":["me"]}`));
  // The only other write: the team file of the project on the board
  t.g.admin = true;
  await github.getPeople();
  await github.saveTeam({ me: 'senior' }, true, 'other/project');
  assert.deepEqual(t.writes().slice(2).map(({ url, options }) => `${options.method} ${url} ${options.redirect}`),
    ['PUT https://api.github.com/repos/team/app/contents/crmatcher-database/team.json error']);
  assert.deepEqual(Object.keys(JSON.parse(t.writes()[2].options.body)), ['message', 'content']);
  for (const { url } of t.calls) assert.equal(new URL(url).origin, 'https://api.github.com');
});

test('nothing is written without a loaded list, or after signing out or changing project', async () => {
  const t = setupPull();
  await assert.rejects(t.github.takeReview(7), /Unknown/);
  await t.open();
  await t.github.getPulls('team/other').catch(() => {});
  await assert.rejects(t.github.takeReview(7), /Unknown/);
  await t.github.getPulls('team/app');
  t.github.signOut();
  await assert.rejects(t.github.takeReview(7), /Unknown/);
  assert.deepEqual(t.writes(), []);
});

test('signing out while GitHub is being checked stops the change', async () => {
  const t = await setupPull().open();
  t.g.readFails = () => { t.github.signOut(); return false; };
  await assert.rejects(t.github.takeReview(7), /signed out/);
  assert.deepEqual(t.writes(), []);
});

for (const [name, state, text] of [
  ['closed', { state: 'closed' }, /closed/],
  ['your own', { author: 'me' }, /your own/],
  ['full', { requested: ['dan'], reviews: [['maya', 'APPROVED']] }, /Two other people/],
  ['already reviewed by you', { reviews: [['me', 'APPROVED']] }, /already a reviewer/],
]) {
  test(`a pull request that is ${name} is checked again and not changed`, async () => {
    const t = await setupPull().open();
    Object.assign(t.g, state);
    const { pull, changed, message } = await t.github.takeReview(7);
    assert.match(message, text);
    assert.ok(pull && !changed);
    assert.deepEqual(t.writes(), []);
  });
}

test('bots and comments by the author do not fill a place', async () => {
  const t = await setupPull({ requested: ['dan'], reviews: [['robot', 'COMMENTED', 'Bot'], ['noa', 'COMMENTED']] }).open();
  assert.ok((await t.github.takeReview(7)).changed);
});

test('when someone else already asked you, nothing is written and it does not count as taken here', async () => {
  const t = await setupPull({ requested: ['me'] }).open();
  const { pull, changed, message } = await t.github.takeReview(7);
  assert.deepEqual([pull.requested.length, changed, message], [1, false, '']);
  assert.deepEqual(t.writes(), []);
});

for (const [name, permission, status, headers, text] of [
  ['the permission is not approved', 'read', 403, {}, /approve the new permission/],
  ['the person may not add reviewers', 'write', 403, {}, /write access/],
  ['the project is hidden from the person', 'write', 404, {}, /write access/],
  ['the reason is unknown', undefined, 403, {}, /Either/],
  ['GitHub rejects it', 'write', 422, {}, /collaborators/],
  ['GitHub limits requests', 'read', 403, { 'retry-after': '60' }, /limiting/],
  ['GitHub is down', 'write', 503, {}, /\(503\)/],
  ['the sign-in is refused', 'write', 401, {}, /nothing changed/],
]) {
  test(`a clear message when ${name}, without a second try`, async () => {
    const t = await setupPull({ permission, write: () => json({}, status, headers) }).open();
    const { pull, changed, message } = await t.github.takeReview(7);
    assert.match(message, text);
    assert.deepEqual([pull.requested, changed], [[], false]);
    assert.equal(t.writes().length, 1);
    assert.ok(t.github.isSignedIn());
  });
}

test('a lost answer is checked on GitHub and never sent twice', async () => {
  const t = await setupPull({ write: (method, g) => { g.requested.push('me'); throw new Error('offline'); } }).open();
  assert.deepEqual([(await t.github.takeReview(7)).changed, t.writes().length], [true, 1]);
  const u = await setupPull({ write: () => { throw new Error('offline'); } }).open();
  const lost = await u.github.takeReview(7);
  assert.deepEqual([lost.changed, u.writes().length], [false, 1]);
  assert.match(lost.message, /internet/);
});

test('going offline after the change: its own answer counts, and no answer at all is said', async () => {
  const readFails = t => t.writes().length > 0;
  const t = await setupPull({ readFails }).open();
  assert.equal((await t.github.takeReview(7)).changed, true);
  const u = await setupPull({ readFails, write: () => { throw new Error('offline'); } }).open();
  const { pull, message } = await u.github.takeReview(7);
  assert.equal(pull, null);
  assert.match(message, /can't tell/);
});

test('being offline before the change writes nothing', async () => {
  const t = await setupPull().open();
  t.g.readFails = () => true;
  await assert.rejects(t.github.takeReview(7), /internet/);
  assert.deepEqual(t.writes(), []);
});

test('it says so when GitHub drops another reviewer', async () => {
  const t = await setupPull({ requested: ['dan'], write: (method, g, item) => { g.requested = ['me']; return json(item(), 201); } }).open();
  assert.match((await t.github.takeReview(7)).message, /dan is no longer a reviewer/);
});

test('two quick clicks send one change', async () => {
  const t = await setupPull().open();
  const [first, second] = await Promise.allSettled([t.github.takeReview(7), t.github.takeReview(7)]);
  assert.ok(first.value.changed);
  assert.equal(second.status, 'rejected');
  assert.equal(t.writes().length, 1);
});
