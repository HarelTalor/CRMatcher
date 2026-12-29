'use strict';

// The checks for news, against a made-up GitHub that answers like the real one (ETags, dates, limits)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGitHub } = require('../src/github');
const { createWatch, createMemory } = require('../src/watch');
const { toNotifications, toRefusal, clean } = require('../src/news');
const { createFollowing } = require('../src/following');
const { createSettings } = require('../src/settings');

const MINUTE = 60000;
console.error = () => {}; // Failed checks are part of these tests

function setup({ follow = [{ project: 'team/app', everything: false }], pulls = {}, file } = {}) {
  const t = { time: Date.parse('2026-01-01T08:00:00Z'), pulls, follow, calls: [], shown: [], fail: null, timers: [], id: 100, eventsAllowed: true };
  t.file = file || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-watch-')), 'news.json');
  const iso = () => new Date(t.time).toISOString();
  const user = login => ({ login, type: login.endsWith('[bot]') ? 'Bot' : 'User' });
  const answer = (body, options, status = 200, headers = {}) => {
    const text = JSON.stringify(body);
    const etag = `W/"${require('node:crypto').createHash('sha1').update(text).digest('hex')}"`;
    if (options.headers['If-None-Match'] === etag) return new Response(null, { status: 304, headers: { etag, ...t.budget?.() } });
    return new Response(text, { status, headers: { etag, ...headers, ...t.budget?.() } });
  };
  const toItem = pull => ({
    number: pull.number, title: pull.title, user: user(pull.author), draft: pull.draft, state: pull.state, merged_at: pull.merged || null,
    created_at: pull.created, updated_at: pull.updated, closed_at: pull.closed || null, requested_reviewers: pull.requested.map(user),
  });
  const fetch = async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(options.method, 'GET');
    const failure = t.fail?.(pathname);
    if (failure === 'offline') throw new Error('offline');
    if (failure === 'silence') return new Promise(() => {}); // A connection that was lost without a word
    if (failure) { t.calls.push([pathname, failure.status]); return failure; }
    const page = list => list.slice(((searchParams.get('page') || 1) - 1) * searchParams.get('per_page'), (searchParams.get('page') || 1) * searchParams.get('per_page'));
    let result;
    const [, project, number, rest] = pathname.match(/^\/repos\/([\w-]+\/[\w-]+)\/(?:pulls|issues)(?:\/(\d+)\/(\w+))?$/) || [];
    if (pathname === '/user') result = answer({ login: 'me' }, options);
    else if (rest === 'reviews') result = answer(page(t.find(project, number).reviews), options);
    else if (rest === 'events') result = t.eventsAllowed ? answer(page([...t.find(project, number).events].reverse()), options) : new Response('{}', { status: 403 });
    else {
      const all = (t.pulls[project] || []).filter(pull => searchParams.get('state') === 'all' || pull.state === 'open');
      const key = searchParams.get('sort');
      result = answer(page(all.sort((a, b) => Date.parse(b[key]) - Date.parse(a[key]) || b.number - a.number).map(toItem)), options);
    }
    t.calls.push([pathname, result.status]);
    return result;
  };
  t.find = (project, number) => t.pulls[project].find(pull => pull.number === Number(number));

  // What people do on GitHub
  t.open = (number, author, more = {}) => {
    const { project = 'team/app', ...rest } = more;
    const pull = { number, title: `Title ${number}`, author, draft: false, state: 'open', requested: [], reviews: [], events: [], created: iso(), updated: iso(), ...rest };
    (t.pulls[project] ||= []).push(pull);
    return pull;
  };
  t.touch = pull => { pull.updated = iso(); };
  t.review = (pull, login, state, touch = true) => {
    pull.reviews.push({ id: ++t.id, user: user(login), state, submitted_at: iso() });
    pull.requested = pull.requested.filter(name => name !== login);
    if (touch) t.touch(pull);
  };
  t.ask = (pull, actor, login) => {
    pull.requested.push(login);
    pull.events.push({ id: ++t.id, event: 'review_requested', actor: user(actor), requested_reviewer: user(login), created_at: iso() });
    t.touch(pull);
  };
  t.unask = (pull, actor, login) => {
    pull.requested = pull.requested.filter(name => name !== login);
    pull.events.push({ id: ++t.id, event: 'review_request_removed', actor: actor && user(actor), requested_reviewer: user(login), created_at: iso() });
    t.touch(pull);
  };
  t.close = (pull, actor, merged) => {
    pull.state = 'closed';
    pull.closed = iso();
    if (merged) { pull.merged = iso(); pull.events.push({ id: ++t.id, event: 'merged', actor: user(actor), created_at: iso() }); }
    pull.events.push({ id: ++t.id, event: 'closed', actor: user(actor), created_at: iso() });
    t.touch(pull);
  };

  const create = () => {
    t.checkTeam ||= async () => { t.teamChecks = (t.teamChecks || 0) + 1; };
    t.github = createGitHub({ clientId: 'x', fetch, patience: 50, now: () => t.time, store: { load: () => ({ accessToken: 'ghu_1' }), save() {}, clear() {} }, onSignedOut: () => t.watch.forget() });
    t.watch = createWatch({
      github: t.github, memory: createMemory(t.file), getFollowed: async () => t.follow, now: () => t.time,
      checkTeam: () => t.checkTeam(),
      notify: async news => {
        const texts = toNotifications(news).map(item => item.title);
        const answers = texts.map(text => !t.refuse?.(text));
        t.shown.push({ ...news, texts: texts.filter((text, i) => answers[i]) });
        await t.whileShowing?.();
        return answers;
      },
      onStatus: status => { t.status = status; }, log: text => (t.log ||= []).push(text),
      setTimer: (action, wait) => { t.wait = wait; return {}; }, clearTimer: () => {},
    });
    t.watch.start();
  };
  t.restart = () => { t.watch?.stop(); create(); };
  // One check after some minutes. Gives the texts that were shown.
  t.after = async (minutes = 2) => {
    t.time += minutes * MINUTE;
    t.shown = [];
    t.calls = [];
    await t.watch.check();
    t.time += 1000;
    return t.shown.flatMap(news => news.texts);
  };
  create();
  return t;
}

const all = [{ project: 'team/app', everything: true }];

test('the first check remembers everything and shows nothing', async () => {
  const t = setup({ follow: all });
  t.review(t.open(1, 'me', { requested: ['dan'] }), 'maya', 'APPROVED');
  t.open(2, 'noa', { requested: ['me'] });
  t.close(t.open(3, 'noa'), 'noa', true);
  t.time += 40 * MINUTE;
  assert.deepEqual(await t.after(0), []);
  assert.deepEqual(await t.after(), []);
  assert.deepEqual(t.calls.map(call => call[1]), [304]); // Nothing changed: one request that does not count
});

test('a new pull request notifies everyone except the person who opened it', async () => {
  const t = setup();
  await t.after(0);
  t.time += MINUTE;
  t.open(1, 'noa');
  t.open(2, 'me');
  t.ask(t.open(3, 'dan'), 'dan', 'me');
  assert.deepEqual(await t.after(1), ['noa opened a pull request', 'dan opened a pull request and asked you to review it']);
  assert.deepEqual(await t.after(), []);
});

test('a draft notifies when it becomes ready', async () => {
  const t = setup();
  await t.after(0);
  const pull = t.open(1, 'noa', { draft: true });
  assert.deepEqual(await t.after(), []);
  t.ask(pull, 'noa', 'me');
  assert.deepEqual(await t.after(), []);
  pull.draft = false;
  t.touch(pull);
  assert.deepEqual(await t.after(), ["noa's pull request is ready, and you were asked to review it"]);
  assert.deepEqual(await t.after(), []);
  for (const draft of [true, false]) { pull.draft = draft; t.touch(pull); assert.deepEqual(await t.after(), []); }
});

test('reviews of your own pull request are shown, others are not', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  const other = t.open(2, 'noa');
  await t.after(0);
  t.time += MINUTE;
  for (const pull of [mine, other]) t.review(pull, 'dan', 'APPROVED');
  t.review(mine, 'maya', 'CHANGES_REQUESTED');
  assert.deepEqual(await t.after(1), ['dan approved your pull request', 'maya asked for changes on your pull request']);
  t.review(mine, 'dan', 'COMMENTED');
  t.review(mine, 'dan', 'COMMENTED');
  t.review(mine, 'me', 'COMMENTED');
  t.review(mine, 'helper[bot]', 'COMMENTED');
  t.review(mine, 'maya', 'PENDING');
  assert.deepEqual(await t.after(), ['dan commented on your pull request']);
  mine.reviews.at(-1).state = 'APPROVED'; // The started review was sent later
  t.touch(mine);
  assert.deepEqual(await t.after(), ['maya approved your pull request']);
});

test('a review is found within half an hour when GitHub does not move the "updated" time', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.review(mine, 'dan', 'APPROVED', false);
  const seen = [];
  for (let i = 0; i < 16; i++) seen.push(...await t.after(2));
  assert.deepEqual(seen, ['dan approved your pull request']);
});

test('being asked for a review is shown, taking one yourself is not', async () => {
  const t = setup();
  const [one, two, three, four] = [1, 2, 3, 4].map(number => t.open(number, 'noa'));
  await t.after(0);
  t.ask(one, 'noa', 'me');
  t.ask(two, 'me', 'me');
  t.ask(three, 'noa', 'dan');
  t.watch.tookReview('team/app', 4);
  t.ask(four, 'me', 'me');
  assert.deepEqual(await t.after(), ["noa asked you to review their own pull request"]);
  // Asked again after a review
  t.review(one, 'me', 'COMMENTED');
  assert.deepEqual(await t.after(), []);
  t.ask(one, 'noa', 'me');
  assert.deepEqual(await t.after(), ["noa asked you to review their own pull request"]);
});

test('"everything" also shows reviews, requests, merged and closed, but not your own', async () => {
  const t = setup({ follow: all });
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(number => t.open(number, 'noa'));
  await t.after(0);
  t.review(a, 'dan', 'APPROVED');
  t.ask(b, 'maya', 'maya');
  t.close(c, 'dan', true);
  assert.deepEqual(await t.after(), ["dan approved noa's pull request", "maya took the review of noa's pull request", "dan merged noa's pull request"]);
  t.close(a, 'me', true);
  t.close(d, 'noa', false);
  t.ask(b, 'me', 'dan');
  t.review(e, 'me', 'APPROVED');
  assert.deepEqual(await t.after(), ["noa closed their own pull request without merging"]);
  assert.deepEqual(await t.after(20), []);
});

test('what an author does with their own pull request says so, and yours stays "your pull request"', () => {
  const title = (kind, actor, author, reviewer) => toNotifications({ me: 'me', summary: false, events: [{ kind, actor, author, reviewer, project: 'team/app', number: 7, title: 'T' }] })[0].title;
  for (const [event, text] of [
    [['merged', 'noa', 'noa'], 'noa merged their own pull request'],
    [['closed', 'noa', 'noa'], 'noa closed their own pull request without merging'],
    [['asked', 'noa', 'noa', 'me'], 'noa asked you to review their own pull request'],
    [['asked', 'noa', 'noa', 'maya'], 'noa asked maya to review their own pull request'],
    [['merged', 'dan', 'noa'], "dan merged noa's pull request"],
    [['asked', 'dan', 'noa', 'maya'], "dan asked maya to review noa's pull request"],
    [['asked', 'maya', 'noa', 'maya'], "maya took the review of noa's pull request"],
    [['merged', 'dan', 'me'], 'dan merged your pull request'],
    [['merged', null, 'noa'], "noa's pull request was merged"],
    [['ready', 'noa', 'noa'], "noa's pull request is ready for review"],
  ]) assert.equal(title(...event), text);
});

test('without "everything", merged and closed are quiet', async () => {
  const t = setup();
  const [a, b] = [t.open(1, 'me'), t.open(2, 'noa')];
  await t.after(0);
  t.close(a, 'noa', true);
  t.close(b, 'noa', false);
  assert.deepEqual(await t.after(), []);
});

test('when GitHub does not say who did it, the text says what happened', async () => {
  const t = setup({ follow: all });
  const [a, b, c] = [1, 2, 3].map(number => t.open(number, 'noa'));
  await t.after(0);
  t.eventsAllowed = false;
  t.ask(a, 'noa', 'me');
  t.close(b, 'dan', true);
  t.close(c, 'dan', false);
  assert.deepEqual(await t.after(), ["You were asked to review noa's pull request", "noa's pull request was merged", "noa's pull request was closed without merging"]);
});

test('closing and reopening does not repeat old news', async () => {
  const t = setup({ follow: all });
  const old = t.open(1, 'me');
  t.review(old, 'dan', 'APPROVED');
  t.close(old, 'me', false);
  const pull = t.open(2, 'me');
  await t.after(0);
  t.review(pull, 'dan', 'APPROVED');
  await t.after();
  t.close(pull, 'me', false);
  assert.deepEqual(await t.after(), []);
  for (const item of [old, pull]) { item.state = 'open'; item.closed = null; t.touch(item); }
  assert.deepEqual(await t.after(), []);
  t.review(old, 'maya', 'APPROVED');
  assert.deepEqual(await t.after(), ['maya approved your pull request']);
});

test('nothing is shown twice after a restart, and news from the time in between is', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.open(2, 'noa');
  assert.equal((await t.after()).length, 1);
  t.review(mine, 'dan', 'APPROVED');
  t.restart();
  assert.deepEqual(await t.after(), ['dan approved your pull request']);
  t.restart();
  assert.deepEqual(await t.after(), []);
});

test('more than three at once, or several after a long time away, become one summary', async () => {
  const t = setup({ follow: [{ project: 'team/app' }, { project: 'team/web' }] });
  const mine = t.open(1, 'me');
  t.pulls['team/web'] = [];
  await t.after(0);
  for (const number of [2, 3, 4]) t.open(number, 'noa');
  assert.equal((await t.after()).length, 3);
  for (const number of [5, 6, 7]) t.open(number, 'noa');
  t.open(1, 'dan', { project: 'team/web' });
  assert.deepEqual(await t.after(), ['4 updates on GitHub']);
  assert.equal(toNotifications(t.shown[0])[0].body, '4 new pull requests in team/app and team/web');
  t.open(8, 'noa');
  t.review(mine, 'dan', 'APPROVED');
  assert.deepEqual(await t.after(600), ['2 updates on GitHub']);
  assert.equal(toNotifications(t.shown[0])[0].url, null);
  t.open(9, 'noa');
  assert.deepEqual(await t.after(600), ['noa opened a pull request']);
});

test('being offline shows nothing, loses nothing, and one lost request does not repeat news', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.open(2, 'noa');
  t.review(mine, 'dan', 'APPROVED');
  t.fail = () => 'offline';
  assert.deepEqual(await t.after(), []);
  assert.equal(t.wait, MINUTE / 2);
  // The list arrives, but reading the reviews fails
  t.fail = pathname => pathname.endsWith('/reviews') && 'offline';
  const first = await t.after();
  t.fail = null;
  const second = await t.after();
  assert.deepEqual([...first, ...second].sort(), ['dan approved your pull request', 'noa opened a pull request']);
  assert.deepEqual(await t.after(), []);
});

test('it waits as long as GitHub asks, and longer each time when GitHub does not say', async () => {
  const t = setup();
  await t.after(0);
  t.fail = () => new Response('{}', { status: 403, headers: { 'retry-after': '600' } });
  await t.after();
  assert.equal(t.wait, 10 * MINUTE);
  await t.after(5); // For example after waking up
  assert.deepEqual([t.calls, t.wait], [[], 5 * MINUTE - 1000]);
  t.fail = () => new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(t.time / 1000 + 1800) } });
  await t.after(6);
  assert.equal(t.wait, 30 * MINUTE);
  t.fail = () => new Response('{}', { status: 429 });
  const waits = [];
  for (let i = 0; i < 6; i++) { await t.after(61); waits.push(t.wait / MINUTE); }
  assert.deepEqual(waits, [4, 8, 16, 32, 60, 60]);
  t.fail = null;
  t.open(1, 'noa');
  assert.equal((await t.after(61)).length, 1);
  assert.equal(t.wait, MINUTE / 2);
});

test('a project that cannot be read does not stop the others, and is not asked all the time', async () => {
  const t = setup({ follow: [{ project: 'team/gone' }, { project: 'team/app' }] });
  t.fail = pathname => pathname.includes('/gone/') && new Response('{}', { status: 404 });
  await t.after(0);
  t.open(1, 'noa');
  assert.equal((await t.after()).length, 1);
  assert.ok(!t.calls.some(([pathname]) => pathname.includes('gone')));
  await t.after(30);
  assert.ok(t.calls.some(([pathname]) => pathname.includes('gone')));
});

test('the levels of the team are checked too, and a problem there does not disturb the news', async () => {
  const t = setup();
  await t.after(0);
  await t.after();
  assert.equal(t.teamChecks, 2);
  t.checkTeam = async () => { throw new Error('offline'); };
  t.open(1, 'noa');
  assert.equal((await t.after()).length, 1);
  assert.equal(t.wait, MINUTE / 2);
  t.checkTeam = async () => { throw Object.assign(new Error('slow'), { limited: true, retryAt: t.time + 20 * MINUTE }); };
  t.open(2, 'noa');
  assert.equal((await t.after()).length, 1);
  assert.equal(t.wait, 20 * MINUTE);
});

test('a newly followed project, or switching "everything", starts quietly', async () => {
  const t = setup();
  t.open(1, 'noa', { project: 'team/web' });
  const pull = t.open(2, 'noa');
  await t.after(0);
  t.review(pull, 'dan', 'APPROVED');
  t.follow = [{ project: 'team/app', everything: true }, { project: 'team/web', everything: true }];
  assert.deepEqual(await t.after(), []);
  t.review(pull, 'maya', 'APPROVED');
  t.open(3, 'dan', { project: 'team/web' });
  assert.equal((await t.after()).length, 2);
  t.follow = [];
  assert.deepEqual(await t.after(), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(t.file)).projects, {});
});

test('many changes while away are read page by page', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.time += MINUTE;
  t.review(mine, 'dan', 'APPROVED');
  for (let number = 2; number <= 250; number++) { t.time += 1000; t.open(number, 'noa'); }
  await t.after(30);
  assert.equal(t.shown.length, 1);
  assert.equal(t.shown[0].events.length, 250);
});

test('signing out during a check stops it and deletes what was remembered', async () => {
  const t = setup();
  await t.after(0);
  t.open(1, 'noa');
  assert.ok(fs.existsSync(t.file));
  t.fail = () => { t.github.signOut(); t.watch.forget(); return null; };
  assert.deepEqual(await t.after(), []);
  assert.ok(!fs.existsSync(t.file));
});

test('only what is needed to compare is saved', async () => {
  const t = setup();
  t.review(t.open(1, 'me', { title: 'Secret plan' }), 'maya', 'APPROVED');
  t.open(2, 'noa', { requested: ['dan', 'me'] });
  await t.after(0);
  const text = fs.readFileSync(t.file, 'utf8');
  assert.ok(!/Secret|dan|maya|noa|ghu_/.test(text), text);
});

test('titles stay plain text on one line, and odd characters are dropped', () => {
  assert.equal(clean('a\n<b>x</b>\u202e\u0000 &amp;  z'), 'a <b>x</b> &amp; z');
  assert.equal([...clean('😀'.repeat(300))].length, 120);
  const [item] = toNotifications({ me: 'me', summary: false, events: [{ kind: 'approved', actor: 'dan', author: 'me', project: 'team/app', number: 7, title: 'תיקון\nשורה' }] });
  assert.deepEqual(item, { title: 'dan approved your pull request', body: 'תיקון שורה\n#7 in team/app', url: 'https://github.com/team/app/pull/7' });
});

test('roles on GitHub decide what is ticked at first, and what someone changed is kept', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-follow-')), 'settings.json');
  let time = 1e12, me = 'me', offline = false;
  const repo = (full_name, admin, push) => ({ full_name, permissions: { admin, push, pull: true } });
  let repositories = [repo('team/lead', true, true), repo('team/dev', false, true), repo('team/reader', false, false)];
  const github = createGitHub({
    clientId: 'x', now: () => time, store: { load: () => ({ accessToken: 'ghu_1' }), save() {}, clear() {} },
    fetch: async url => {
      if (offline) throw new Error('offline');
      const { pathname } = new URL(url);
      return new Response(JSON.stringify(pathname === '/user' ? { login: me } : pathname === '/user/installations' ? { installations: [{ id: 1 }] } : { repositories }));
    },
  });
  const create = () => createFollowing({ github, settings: createSettings(file), now: () => time });
  let following = create();
  assert.deepEqual((await following.list()).map(item => [item.name, item.role, item.ticked, item.everything]),
    [['team/dev', 'write', true, false], ['team/lead', 'admin', true, true], ['team/reader', 'read', false, false]]);
  assert.deepEqual(await following.getFollowed(), [{ project: 'team/dev', everything: false }, { project: 'team/lead', everything: true }]);

  assert.throws(() => following.choose('team/dev', 'everything', true)); // Only a team leader
  assert.throws(() => following.choose('team/other', 'ticked', true));
  assert.throws(() => following.choose('team/dev', 'role', true));
  assert.throws(() => following.choose('team/dev', 'ticked', 'yes'));
  following.choose('team/dev', 'ticked', false);
  following.choose('team/reader', 'ticked', true);
  following = create();
  assert.deepEqual((await following.getFollowed()).map(item => item.project), ['team/lead', 'team/reader']);

  // No longer an admin: "everything" stops at the next look at the roles, also when GitHub was away for a moment
  repositories = [repo('team/lead', false, true)];
  offline = true;
  time += 31 * MINUTE;
  assert.equal((await following.getFollowed())[0].everything, true);
  offline = false;
  assert.deepEqual(await following.getFollowed(), [{ project: 'team/lead', everything: false }]);
  // Someone else on this computer starts fresh
  following.choose('team/lead', 'ticked', false);
  github.signOut();
  following.forget();
  await assert.rejects(following.list());
});

// ---------- Found in a review of 1.0.4 ----------

test('a review just before merging is not lost', async () => {
  for (const [everything, expected] of [[false, ['dan approved your pull request']], [true, ['dan approved your pull request', 'dan merged your pull request']]]) {
    const t = setup({ follow: [{ project: 'team/app', everything }] });
    const mine = t.open(1, 'me');
    await t.after(0);
    t.review(mine, 'dan', 'APPROVED');
    t.close(mine, 'dan', true);
    assert.deepEqual(await t.after(), expected);
    assert.deepEqual(await t.after(40), []);
  }
});

test('news from before "everything" changed is still shown', async () => {
  for (const everything of [false, true]) {
    const t = setup({ follow: [{ project: 'team/app', everything }] });
    const mine = t.open(1, 'me');
    await t.after(0);
    t.review(mine, 'dan', 'CHANGES_REQUESTED');
    t.ask(t.open(2, 'noa'), 'noa', 'me');
    t.follow = [{ project: 'team/app', everything: !everything }];
    assert.deepEqual(await t.after(), ['dan asked for changes on your pull request', 'noa opened a pull request and asked you to review it']);
    assert.deepEqual(await t.after(), []);
  }
});

test('a review taken before the pull request was noticed is not "asked by" someone', async () => {
  for (const allowed of [true, false]) {
    const t = setup();
    await t.after(0);
    t.eventsAllowed = allowed;
    t.ask(t.open(1, 'noa'), 'me', 'me');
    t.watch.tookReview('team/app', 1);
    t.ask(t.open(2, 'noa'), 'maya', 'me');
    assert.deepEqual(await t.after(), ['noa opened a pull request', 'noa opened a pull request',
      allowed ? "maya asked you to review noa's pull request" : "You were asked to review noa's pull request"]);
  }
});

test('being asked again right after a review is noticed once', async () => {
  const t = setup();
  const pull = t.open(1, 'noa');
  t.ask(pull, 'noa', 'me');
  await t.after(0);
  t.review(pull, 'me', 'COMMENTED');
  t.time += 5000;
  t.ask(pull, 'noa', 'me');
  assert.deepEqual(await t.after(), ["noa asked you to review their own pull request"]);
  t.touch(pull);
  assert.deepEqual(await t.after(), []);
});

test('a project with a server error does not silence the others', async () => {
  const t = setup({ follow: [{ project: 'team/aaa' }, { project: 'team/app' }] });
  await t.after(0);
  t.fail = pathname => pathname.includes('/aaa/') && new Response('{}', { status: 502 });
  t.open(1, 'noa');
  assert.equal((await t.after()).length, 1);
  for (let i = 0; i < 8; i++) await t.after();
  t.open(2, 'noa');
  t.open(3, 'noa');
  assert.equal((await t.after()).length, 2); // Not a summary: this project was checked all along
});

test('a reopened pull request that was forgotten still notifies about later reviews', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  t.review(mine, 'dan', 'APPROVED');
  await t.after(0);
  t.touch(mine);
  await t.after();
  t.close(mine, 'me', false);
  await t.after();
  t.open(2, 'me', { created: new Date(t.time + 20 * MINUTE).toISOString(), updated: new Date(t.time + 20 * MINUTE).toISOString() });
  await t.after(21);
  mine.state = 'open'; mine.closed = null; t.touch(mine);
  assert.deepEqual(await t.after(), []);
  t.review(mine, 'maya', 'APPROVED');
  assert.deepEqual(await t.after(), ['maya approved your pull request']);
});

test('an older answer from GitHub does not repeat news', async () => {
  const t = setup({ follow: all });
  const pull = t.open(1, 'noa');
  await t.after(0);
  const before = { ...pull };
  t.close(pull, 'dan', true);
  assert.equal((await t.after()).length, 1);
  const now = t.pulls['team/app'][0];
  t.pulls['team/app'][0] = before;
  assert.deepEqual(await t.after(), []);
  t.pulls['team/app'][0] = now;
  assert.deepEqual(await t.after(), []);
});

test('a limit that only the text mentions slows everything down', async () => {
  const t = setup({ follow: [{ project: 'team/app' }, { project: 'team/web' }] });
  t.pulls['team/web'] = [];
  await t.after(0);
  t.fail = () => new Response('{"message":"You have exceeded a secondary rate limit."}', { status: 403 });
  await t.after();
  assert.deepEqual([t.calls.length, t.wait], [1, 4 * MINUTE]);
});

test('signing out while the projects are read does not pass them on', async () => {
  let release;
  const github = { getLogin: async () => 'a', getProjects: () => new Promise(resolve => { release = () => resolve([{ name: 'a/secret', role: 'admin' }]); }) };
  const following = createFollowing({ github, settings: { get: () => null, set() {} } });
  const late = following.list();
  await new Promise(resolve => setImmediate(resolve));
  following.forget();
  release();
  await assert.rejects(late);
  github.getLogin = async () => 'b';
  github.getProjects = async () => [];
  assert.deepEqual(await following.getFollowed(), []);
});

// ---------- The author hears who becomes a reviewer ----------

test('the author hears who took or was asked for the review', async () => {
  for (const everything of [false, true]) {
    const t = setup({ follow: [{ project: 'team/app', everything }] });
    const mine = t.open(1, 'me');
    const draft = t.open(2, 'me', { draft: true });
    await t.after(0);
    t.time += MINUTE;
    t.ask(mine, 'dan', 'dan');
    t.ask(mine, 'maya', 'noa');
    t.ask(mine, 'me', 'yossi'); // Your own action
    t.ask(draft, 'dan', 'dan');
    assert.deepEqual(await t.after(1), ['dan took the review of your pull request', 'maya asked noa to review your pull request', 'dan took the review of your pull request']);
    t.touch(mine);
    assert.deepEqual(await t.after(), []);
    assert.deepEqual(await t.after(40), []);
    t.restart();
    assert.deepEqual(await t.after(), []);
  }
});

test('others do not hear who took a review, and the author hears about a quick take and release', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  const other = t.open(2, 'noa');
  await t.after(0);
  t.ask(other, 'dan', 'dan');
  t.ask(mine, 'dan', 'dan');
  t.time += 1000;
  t.unask(mine, 'dan', 'dan');
  const both = ['dan took the review of your pull request', 'dan released the review of your pull request'];
  assert.deepEqual(await t.after(0.5), both);
  assert.deepEqual(await t.after(40), []);
  // Again, for the same person: new events are new news
  t.ask(mine, 'dan', 'dan');
  t.time += 1000;
  t.unask(mine, 'dan', 'dan');
  t.restart();
  assert.deepEqual(await t.after(0.5), both);
  t.restart();
  assert.deepEqual(await t.after(0.5), []);
});

test('without a name from GitHub the text about a new reviewer is still true', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.eventsAllowed = false;
  t.ask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(), ['dan is now a reviewer on your pull request']);
});

test('after updating from 1.0.5 older reviewers are not news, newer ones are', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  t.ask(mine, 'dan', 'dan');
  const second = t.open(2, 'me');
  t.ask(second, 'dan', 'dan');
  await t.after(0);
  await t.after();
  t.watch.stop();
  const old = JSON.parse(fs.readFileSync(t.file, 'utf8'));
  delete old.projects['team/app'].format;
  for (const pull of Object.values(old.projects['team/app'].pulls)) pull.asked = [];
  fs.writeFileSync(t.file, JSON.stringify(old));
  t.time += MINUTE;
  t.ask(mine, 'maya', 'maya');
  t.restart();
  assert.deepEqual(await t.after(), ['maya took the review of your pull request']);
  assert.deepEqual(await t.after(40), []);
});

test('someone with write access but no admin rights hears about it with the first settings', async () => {
  const t = setup();
  const github = { getLogin: async () => 'me', getProjects: async () => [{ name: 'team/app', role: 'write' }] };
  t.follow = await createFollowing({ github, settings: { get: () => null, set() {} } }).getFollowed();
  assert.deepEqual(t.follow, [{ project: 'team/app', everything: false }]);
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(), ['dan took the review of your pull request']);
});

// ---------- Releasing a review ----------

test('the author and a team leader hear who released or was removed, once', async () => {
  for (const everything of [false, true]) {
    const t = setup({ follow: [{ project: 'team/app', everything }] });
    const mine = t.open(1, 'me', { requested: ['dan', 'maya', 'yossi'] });
    const other = t.open(2, 'noa', { requested: ['dan', 'me'] });
    await t.after(0);
    t.unask(mine, 'dan', 'dan');
    t.unask(mine, 'maya', 'yossi');
    t.unask(mine, 'me', 'maya'); // Your own action
    t.unask(other, 'dan', 'dan');
    t.unask(other, 'noa', 'me');
    const events = (await t.after()).length ? toNotifications({ ...t.shown[0], summary: false }).map(item => item.title) : [];
    assert.deepEqual(events, ['dan released the review of your pull request', 'maya removed yossi as a reviewer from your pull request',
      ...(everything ? ["dan released the review of noa's pull request", 'noa removed you as a reviewer from their own pull request'] : [])]);
    assert.deepEqual(await t.after(), []);
    t.restart();
    assert.deepEqual(await t.after(40), []);
  }
});

test('submitting a review, merging or closing is not a release', async () => {
  for (const allowed of [true, false]) {
    const t = setup({ follow: all });
    const [one, two, three] = [1, 2, 3].map(number => t.open(number, 'me', { requested: ['dan'] }));
    await t.after(0);
    t.eventsAllowed = allowed;
    t.review(one, 'dan', 'COMMENTED');
    one.events.push({ id: 5, event: 'review_request_removed', actor: { login: 'dan' }, requested_reviewer: { login: 'dan' }, created_at: one.updated }); // Even if GitHub writes this too
    two.requested = [];
    t.close(two, 'me', true);
    three.requested = [];
    t.close(three, 'me', false);
    const texts = await t.after();
    assert.deepEqual(texts.slice(0, 1), ['dan commented on your pull request']);
    assert.ok(!texts.some(text => /reviewer|released/.test(text)), texts.join());
    assert.deepEqual(await t.after(), []);
    assert.deepEqual(await t.after(40), []);
  }
});

test('a release without a name, and one that GitHub lists late', async () => {
  const t = setup();
  const mine = t.open(1, 'me', { requested: ['dan', 'maya'] });
  await t.after(0);
  t.eventsAllowed = false;
  t.unask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(), ['dan is no longer a reviewer on your pull request']);
  t.eventsAllowed = true;
  mine.requested = [];
  t.touch(mine);
  assert.deepEqual(await t.after(), []); // The list and the events do not agree yet
  const updated = mine.updated;
  t.unask(mine, 'maya', 'maya');
  mine.updated = updated;
  assert.deepEqual(await t.after(), ['maya released the review of your pull request']);
  assert.deepEqual(await t.after(), []);
  assert.ok(t.calls.every(call => call[1] === 304));
});

test('a late review is not a release, and a review nobody explains is forgotten', async () => {
  const t = setup();
  const mine = t.open(1, 'me', { requested: ['dan', 'maya'] });
  await t.after(0);
  mine.requested = [];
  t.touch(mine);
  assert.deepEqual(await t.after(), []);
  t.review(mine, 'dan', 'APPROVED', false);
  assert.deepEqual(await t.after(), ['dan approved your pull request']);
  for (let i = 0; i < 6; i++) assert.deepEqual(await t.after(), []);
  await t.after();
  assert.ok(t.calls.every(call => call[1] === 304));
});

test('releasing your own review in the app is not news', async () => {
  const t = setup({ follow: all });
  const pull = t.open(1, 'noa', { requested: ['me'] });
  await t.after(0);
  t.eventsAllowed = false;
  t.unask(pull, 'me', 'me');
  t.watch.releasedReview('team/app', 1);
  assert.deepEqual(await t.after(), []);
});

test('a review is still news when reading the events failed once', async () => {
  const t = setup();
  const mine = t.open(1, 'me', { requested: ['dan', 'maya'] });
  await t.after(0);
  t.review(mine, 'maya', 'APPROVED');
  t.unask(mine, 'dan', 'dan');
  t.fail = path => path.endsWith('/events') && new Response('{}', { status: 502 });
  assert.deepEqual(await t.after(), []);
  t.fail = null;
  assert.deepEqual(await t.after(), ['maya approved your pull request', 'dan released the review of your pull request']);
  assert.deepEqual(await t.after(40), []);
});

test('a late event list does not turn your own request into news', async () => {
  for (const who of ['me', 'maya']) {
    const t = setup();
    const mine = t.open(1, 'me');
    t.ask(mine, 'dan', 'dan'); // Took and released it before
    t.time += MINUTE;
    t.unask(mine, 'dan', 'dan');
    await t.after(0);
    t.ask(mine, who, 'dan');
    const late = mine.events.pop();
    assert.deepEqual(await t.after(), []);
    mine.events.push(late);
    assert.deepEqual(await t.after(), who === 'me' ? [] : ['maya asked dan to review your pull request']);
    assert.deepEqual(await t.after(40), []);
  }
  // It never comes: say what is certainly true, once
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  mine.requested = ['dan'];
  t.touch(mine);
  const texts = [];
  for (let i = 0; i < 8; i++) texts.push(...await t.after());
  assert.deepEqual(texts, ['dan is now a reviewer on your pull request']);
});

test('without the events, a review that GitHub lists early is not a release', async () => {
  const t = setup();
  t.eventsAllowed = false;
  const mine = t.open(1, 'me', { requested: ['dan'] });
  await t.after(0);
  t.review(mine, 'dan', 'APPROVED');
  mine.requested = ['dan']; // Still on the list
  assert.deepEqual(await t.after(), ['dan approved your pull request']);
  mine.requested = [];
  t.touch(mine);
  assert.deepEqual(await t.after(), []);
});

// ---------- Since 1.0.7 ----------

const took = name => `${name} took the review of your pull request`;
const released = name => `${name} released the review of your pull request`;

test('events that GitHub lists late are still news, once', async () => {
  for (const minutes of [3, 12, 25]) {
    const t = setup();
    const mine = t.open(1, 'me');
    await t.after(0);
    t.ask(mine, 'dan', 'dan');
    t.time += 1000;
    t.unask(mine, 'dan', 'dan');
    const late = mine.events.splice(0);
    for (let i = 0; i < minutes; i++) assert.deepEqual(await t.after(1), []);
    mine.events.push(...late);
    const texts = [];
    for (let i = 0; i < 40; i++) texts.push(...await t.after(1));
    assert.deepEqual(texts, [took('dan'), released('dan')], `${minutes} minutes`);
  }
});

test('a reviewer without an event is said once, also when the event comes later', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  const late = mine.events.splice(0);
  const texts = [];
  for (let i = 0; i < 14; i++) texts.push(...await t.after(1));
  mine.events.push(...late);
  for (let i = 0; i < 40; i++) texts.push(...await t.after(1));
  assert.deepEqual(texts, ['dan is now a reviewer on your pull request']);
  t.unask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(0.5), [released('dan')]);
});

test('when the events were refused for a while, they are not told again later', async () => {
  for (const status of [403, 404]) {
    const t = setup();
    const mine = t.open(1, 'me');
    await t.after(0);
    t.fail = path => path.endsWith('/events') && new Response('{}', { status });
    t.ask(mine, 'dan', 'dan');
    assert.deepEqual(await t.after(0.5), ['dan is now a reviewer on your pull request']);
    t.fail = null;
    assert.deepEqual(await t.after(5), []);
    t.unask(mine, 'dan', 'dan');
    assert.deepEqual(await t.after(0.5), [released('dan')]);
    assert.deepEqual(await t.after(40), []);
  }
});

test('events on a later page are read', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  for (let i = 0; i < 230; i++) mine.events.push({ id: 1000 + i, event: 'labeled', actor: { login: 'dan' }, created_at: mine.created });
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.time += 1000;
  t.unask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(0.5), [took('dan'), released('dan')]);
  assert.equal(t.calls.filter(call => call[0].endsWith('/events')).length, 4); // The first page, then all of them
});

test('a team leader hears about quick changes too, but nobody hears about their own', async () => {
  const t = setup({ follow: [{ project: 'team/app', everything: true }, { project: 'team/web', everything: false }] });
  const other = t.open(1, 'noa');
  const mine = t.open(2, 'me', { project: 'team/web' });
  const theirs = t.open(3, 'noa', { project: 'team/web' });
  await t.after(0);
  for (const pull of [other, theirs]) { t.ask(pull, 'dan', 'dan'); t.unask(pull, 'dan', 'dan'); }
  for (const pull of [other, mine]) { t.ask(pull, 'me', 'maya'); t.unask(pull, 'me', 'maya'); t.ask(pull, 'me', 'me'); t.unask(pull, 'me', 'me'); }
  assert.deepEqual(await t.after(0.5), ["dan took the review of noa's pull request", "dan released the review of noa's pull request"]);
  t.ask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  assert.deepEqual(await t.after(40), []);
});

test('more than three changes become one summary', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  for (const name of ['dan', 'maya']) { t.ask(mine, name, name); t.unask(mine, name, name); }
  assert.deepEqual(await t.after(0.5), ['4 updates on GitHub']);
  assert.deepEqual(await t.after(0.5), []);
});

test('someone who takes a new pull request right after it was opened is news, being asked by its author is not', async () => {
  const t = setup({ follow: all });
  await t.after(0);
  const pull = t.open(1, 'noa');
  t.ask(pull, 'noa', 'maya');
  t.time += 1000;
  t.ask(pull, 'dan', 'dan');
  assert.deepEqual(await t.after(0.5), ['noa opened a pull request', "dan took the review of noa's pull request"]);
  assert.deepEqual(await t.after(40), []);
});

test('after updating from 1.0.6 old changes are quiet, and later ones are not', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  t.ask(mine, 'dan', 'dan');
  t.time += 1000;
  t.unask(mine, 'dan', 'dan');
  t.time += 1000;
  t.ask(mine, 'dan', 'dan');
  await t.after(0);
  t.watch.stop();
  const old = JSON.parse(fs.readFileSync(t.file, 'utf8')); // As 1.0.6 wrote it
  const look = old.projects['team/app'];
  look.format = 2;
  look.pulls[1] = { updated: mine.updated, open: true, asked: ['dan'], reviews: [], askedAt: mine.updated };
  fs.writeFileSync(t.file, JSON.stringify(old));
  t.time += MINUTE;
  t.ask(mine, 'maya', 'maya');
  t.time += 1000;
  t.unask(mine, 'maya', 'maya');
  t.restart();
  assert.deepEqual(await t.after(0.5), [took('maya'), released('maya')]);
  t.restart();
  assert.deepEqual(await t.after(40), []);
});

test('what Windows refuses is news again until it is shown, and what it took is not repeated', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.review(mine, 'maya', 'APPROVED');
  t.time += 1000;
  t.ask(mine, 'dan', 'dan');
  t.refuse = text => /dan/.test(text);
  assert.deepEqual(await t.after(0.5), ['maya approved your pull request']);
  assert.deepEqual(await t.after(0.5), []);
  t.refuse = null;
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  assert.deepEqual(await t.after(40), []);
  // Also after a restart while everything is refused
  t.unask(mine, 'dan', 'dan');
  t.refuse = () => true;
  assert.deepEqual(await t.after(0.5), []);
  t.refuse = null;
  t.restart();
  assert.deepEqual(await t.after(0.5), [released('dan')]);
});

test('closing the app while Windows shows the news does not repeat it, signing out then leaves nothing', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.whileShowing = () => { t.watch.quitting(); t.watch.stop(); };
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  t.whileShowing = null;
  t.restart();
  assert.deepEqual(await t.after(0.5), []);
  t.unask(mine, 'dan', 'dan');
  t.whileShowing = () => t.watch.forget();
  await t.after(0.5);
  assert.equal(fs.existsSync(t.file), false);
});

test('it checks every 30 seconds, less often with many projects or when the hourly limit runs low', async () => {
  const names = Array.from({ length: 10 }, (_, i) => ({ project: `team/p${i}`, everything: false }));
  const t = setup({ follow: names.slice(0, 5) });
  await t.after(0);
  assert.equal(t.wait, MINUTE / 2);
  t.follow = names;
  await t.after();
  assert.equal(t.wait, MINUTE);
  t.follow = names.slice(0, 1);
  for (const [left, wait] of [[4000, MINUTE / 2], [1000, 5 * MINUTE], [100, 20 * MINUTE]]) {
    t.budget = () => ({ 'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(left), 'x-ratelimit-reset': String(Math.floor(t.time / 1000) + 20 * 60) });
    await t.after(61);
    assert.ok(Math.abs(t.wait - wait) < 3000, `${left}: ${t.wait}`);
  }
  assert.equal(t.status.problem, 'low');
});

test('the status says in one word what is wrong, and the log has no names', async () => {
  const t = setup();
  await t.after(0);
  assert.deepEqual([t.status.problem, t.status.at], [null, t.time - 1000]);
  t.fail = () => 'offline';
  await t.after();
  await t.after();
  assert.equal(t.status.problem, 'offline');
  t.fail = path => path.includes('/pulls') && new Response('{"message":"team/app is secret"}', { status: 404 });
  await t.after();
  assert.deepEqual([t.status.problem, t.status.projects], ['refused', ['team/app']]);
  t.fail = path => path.includes('/pulls') && new Response('{}', { status: 502 });
  await t.after(31);
  assert.deepEqual([t.status.problem, t.status.detail], ['github', 502]);
  t.fail = () => new Response('{}', { status: 403, headers: { 'retry-after': '600' } });
  await t.after();
  assert.deepEqual([t.status.problem, t.status.until > t.time], ['wait', true]);
  t.fail = null;
  t.follow = [];
  await t.after(11);
  assert.equal(t.status.problem, 'no-project');
  t.follow = [{ project: 'team/app', everything: false }];
  await t.after();
  assert.equal(t.status.problem, null);
  assert.deepEqual(t.log, ['check: working, projects: 1', 'check: offline', 'check: refused', 'check: github 502', 'check: wait', 'check: no-project', 'check: working, projects: 1']);
});

// These four failed in 1.0.6: someone takes the review and keeps it, and the author hears nothing
test('one request without an answer does not stop the checks', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.fail = path => path.endsWith('/pulls') && 'silence';
  const check = t.after(0.5);
  assert.equal(await Promise.race([check.then(() => 'ended'), new Promise(resolve => setTimeout(resolve, 2000, 'stuck'))]), 'ended');
  assert.equal(t.status.problem, 'offline');
  t.fail = null;
  assert.deepEqual(await t.after(0.5), [took('dan')]);
});

test('Electron says "show" before Windows refuses, and that is still a refusal', async () => {
  const { createToasts } = require('../src/toasts');
  const { EventEmitter } = require('node:events');
  const make = (...steps) => createToasts(class extends EventEmitter {
    static isSupported() { return true; }
    show() { for (const [wait, name, text] of steps) setTimeout(() => this.emit(name, {}, text), wait); }
  }, { grace: 60, noAnswer: 150 }).showNotification({ title: 'x', body: '' });
  assert.equal(await make([0, 'show']), null);
  assert.equal(await make(), null);
  const text = 'Settings prevent the notification from being delivered. (-2143420143)';
  assert.equal(await make([0, 'show'], [20, 'failed', text]), text);
  assert.equal(await make([5, 'failed', 'no']), 'no');
  assert.deepEqual([text, 'x (-2143420140)', 'WinAPI: Show failed, ERROR y (-2147024891)', 'no'].map(toRefusal), ['off', 'off', '-2147024891', 'unknown']);
});

test('one 404 does not silence a project for half an hour', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.fail = path => path.endsWith('/pulls') && new Response('{}', { status: 404 });
  await t.after(0.5);
  t.fail = null;
  assert.deepEqual(await t.after(5), [took('dan')]);
});

test('a review taken just before the pull request was merged is still news', async () => {
  for (const merged of [true, false]) {
    const t = setup();
    const mine = t.open(1, 'me');
    t.ask(mine, 'maya', 'maya');
    await t.after(0);
    t.ask(mine, 'dan', 'dan');
    t.time += 1000;
    t.close(mine, 'me', merged);
    assert.deepEqual(await t.after(0.5), [took('dan')]);
    assert.deepEqual(await t.after(40), []);
  }
});

test('a partial refusal and a restart repeat nothing, and lose nothing', async () => {
  const t = setup({ follow: [{ project: 'team/app', everything: false }, { project: 'team/web', everything: false }] });
  const mine = t.open(1, 'me');
  const web = t.open(2, 'me', { project: 'team/web' });
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.ask(web, 'maya', 'maya');
  t.refuse = text => /dan/.test(text);
  assert.deepEqual(await t.after(0.5), [took('maya')]);
  t.restart();
  t.fail = () => 'offline';
  assert.deepEqual(await t.after(0.5), []);
  t.restart();
  t.fail = null;
  t.refuse = null;
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  t.restart();
  assert.deepEqual(await t.after(0.5), []);
  assert.equal(JSON.parse(fs.readFileSync(t.file, 'utf8')).delivered, undefined);
});

test('while Windows refuses, GitHub is not asked for more than before, and no title is saved', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.refuse = () => true;
  await t.after(0.5);
  for (let i = 0; i < 20; i++) {
    await t.after(2);
    assert.ok(t.calls.every(call => call[1] === 304) || t.calls.length < 5, JSON.stringify(t.calls));
  }
  assert.ok(!/Title/.test(fs.readFileSync(t.file, 'utf8')));
  assert.equal(t.log.filter(line => line.startsWith('news:')).length, 1); // Not a line for every try
  t.refuse = null;
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  assert.deepEqual(await t.after(0.5), []);
});

test('closing the app while Windows refuses again and again loses nothing', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.refuse = () => true;
  await t.after(0.5);
  t.whileShowing = () => { t.watch.quitting(); t.watch.stop(); };
  await t.after(0.5);
  t.whileShowing = t.refuse = null;
  t.restart();
  assert.deepEqual(await t.after(0.5), [took('dan')]);
});

test('taking your own review in the app stays quiet while Windows is still showing other news', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  const other = t.open(2, 'noa');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  t.whileShowing = () => { t.ask(other, 'me', 'me'); t.watch.tookReview('team/app', 2); };
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  t.whileShowing = null;
  assert.deepEqual(await t.after(0.5), []);
});

test('the log says why something stays quiet', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'me', 'dan');
  await t.after(0.5);
  t.eventsAllowed = false;
  t.ask(mine, 'maya', 'maya');
  await t.after(0.5);
  assert.deepEqual(t.log, ['check: working, projects: 1', 'quiet: done by this account', 'events: refused 403', 'news: 1 found, 1 taken by Windows']);
});

// ---------- Found in the review of 1.0.7 ----------

test('being asked between the list and the events of one check is not lost', async () => {
  for (const actor of ['noa', 'dan']) {
    const t = setup({ follow: all });
    await t.after(0);
    const pull = t.open(1, 'noa');
    let isDone = false;
    t.fail = path => { if (path.endsWith('/events') && !isDone) { isDone = true; t.time += 1000; t.ask(pull, actor, 'me'); } };
    const texts = await t.after(0.5);
    for (let i = 0; i < 20; i++) texts.push(...await t.after(1));
    assert.equal(texts[0], 'noa opened a pull request');
    assert.equal(texts.length, 2, JSON.stringify(texts));
    assert.match(texts[1], new RegExp(`^${actor} asked you to review`));
  }
});

test('an older list of events from GitHub does not repeat news', async () => {
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  assert.deepEqual(await t.after(0.5), [took('dan')]);
  const events = mine.events.splice(0);
  assert.deepEqual(await t.after(3), []);
  mine.events.push(...events);
  for (let i = 0; i < 15; i++) assert.deepEqual(await t.after(3), []);
});

test('late events survive a change of "everything", a merge, and one refusal', async () => {
  const later = async (t, mine, late) => { mine.events.push(...late); const texts = []; for (let i = 0; i < 25; i++) texts.push(...await t.after(2)); return texts; };
  for (const everything of [true, false]) {
    const t = setup({ follow: [{ project: 'team/app', everything: !everything }] });
    const mine = t.open(1, 'me');
    await t.after(0);
    t.ask(mine, 'dan', 'dan');
    const late = mine.events.splice(0);
    await t.after(0.5);
    t.follow = [{ project: 'team/app', everything }];
    await t.after(0.5);
    assert.deepEqual(await later(t, mine, late), [took('dan')]);
  }
  const t = setup();
  const mine = t.open(1, 'me');
  await t.after(0);
  t.ask(mine, 'dan', 'dan');
  const late = mine.events.splice(0);
  t.time += 1000;
  t.close(mine, 'me', true);
  assert.deepEqual(await t.after(0.5), []);
  assert.deepEqual(await later(t, mine, late), [took('dan')]);

  const other = setup();
  const pull = other.open(1, 'me');
  await other.after(0);
  other.ask(pull, 'dan', 'dan');
  other.time += 1000;
  other.unask(pull, 'dan', 'dan');
  other.fail = path => path.endsWith('/events') && new Response('{}', { status: 404 });
  assert.deepEqual(await other.after(0.5), []);
  other.fail = null;
  assert.deepEqual(await later(other, pull, []), [took('dan'), released('dan')]);
});

test('the log is short and can be deleted', () => {
  const { createLog } = require('../src/log');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-log-')), 'log.txt');
  const log = createLog(file, { max: 3, now: () => 0 });
  for (const text of ['one', 'two', 'three\nlines', 'four']) log.write(text);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n'), ['two', 'three lines', 'four'].map(text => `1970-01-01T00:00:00.000Z ${text}`));
  createLog(file, { max: 3 }).write('five');
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 3);
  log.clear();
  assert.equal(fs.existsSync(file), false);
});
