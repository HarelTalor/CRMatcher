'use strict';

// Juniors and seniors: the team file, the rules for the two boxes, and saving. Against a made-up GitHub.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitHub } = require('../src/github');
const { parseTeam, buildTeam, getSha } = require('../src/team');
const { getSlots, getPlace } = require('../src/ui/reviewers');

const MINUTE = 60000;
const URL_OF_FILE = 'https://api.github.com/repos/team/app/contents/crmatcher-database/team.json';
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const person = (login, type = 'User') => ({ login, type, avatar_url: '' });
const teamText = (levels, more = {}) => JSON.stringify({ version: 1, levels, ...more });

// ---------- The rules ----------

const LEVELS = { sam: 'senior', sue: 'senior', jon: 'junior' };
const pullOf = (...logins) => ({ author: 'noa', requested: logins.map(login => person(login)), reviews: [] });

test('who is in which box', () => {
  for (const [logins, first, second, more, needsSenior = false] of [
    [[], null, null, 0],
    [['Sam'], null, 'Sam', 0],
    [['jon'], 'jon', null, 0],
    [['new'], 'new', null, 0],
    [['sam', 'sue'], 'sam', 'sue', 0],
    [['sue', 'sam'], 'sue', 'sam', 0],
    [['sam', 'jon'], 'jon', 'sam', 0],
    [['jon', 'sam'], 'jon', 'sam', 0],
    [['jon', 'new'], 'jon', 'new', 0, true],
    [['jon', 'new', 'sam'], 'jon', 'sam', 1],
    [['sam', 'jon', 'sue'], 'jon', 'sam', 1],
    [['jon', 'new', 'eva'], 'jon', 'new', 1, true],
    [['sam', 'sue', 'jon', 'new'], 'sam', 'sue', 2],
  ]) {
    const { slots, others, needsSenior: needs } = getSlots(pullOf(...logins), LEVELS);
    assert.deepEqual([slots[0]?.login ?? null, slots[1]?.login ?? null, others.length, needs], [first, second, more, needsSenior], logins.join());
  }
});

test('which box someone can take', () => {
  // [who is there, box for a junior, box for a senior]
  for (const [logins, junior, senior] of [
    [[], 0, 1], [['jon'], -1, 1], [['sam'], 0, 0], [['jon', 'sam'], -1, -1], [['sam', 'sue'], -1, -1], [['jon', 'new'], -1, 1], [['jon', 'new', 'sam'], -1, -1],
  ]) {
    assert.deepEqual([getPlace(pullOf(...logins), LEVELS, 'eva'), getPlace(pullOf(...logins), LEVELS, 'SUE')], [junior, senior], logins.join());
  }
});

test('without levels the boxes are in the order of GitHub', () => {
  for (const [logins, place] of [[[], 0], [['sam'], 1], [['sam', 'jon'], -1], [['jon', 'new', 'sam'], -1]]) {
    const { slots, others, needsSenior } = getSlots(pullOf(...logins), null);
    assert.deepEqual([...slots.filter(Boolean), ...others].map(one => one.login), logins);
    assert.equal(needsSenior, false);
    assert.equal(getPlace(pullOf(...logins), null, 'eva'), place);
  }
});

// ---------- The file ----------

test('a file that is not understood is refused', () => {
  const parse = text => parseTeam(Buffer.from(text));
  for (const text of ['', '{', 'null', '[]', '1', '{}', '{"version":1}', '{"version":2,"levels":{}}', '{"version":"1","levels":{}}', '{"version":1,"levels":[]}',
    '{"version":1,"levels":null}', '{"version":1,"levels":{"a":"boss"}}', '{"version":1,"levels":{"a":null}}', '{"version":1,"levels":{"a":"junior","A":"senior"}}', `${teamText({})}${' '.repeat(600000)}`]) {
    assert.equal(parse(text), null, text.slice(0, 50));
  }
  assert.equal(parseTeam(Buffer.from([0xff, 0xfe, 0x7b])), null);
  assert.deepEqual(parse(`\ufeff${teamText({ Dan: 'senior' })}`).levels, { dan: 'senior' });
});

test('a save keeps unknown fields and people, in a fixed order', () => {
  const { data } = parseTeam(Buffer.from('{"note":{"a":1},"levels":{"Zoe":"junior","Dan":"junior"},"version":1}'));
  const text = String(buildTeam(data, [['dan', 'senior'], ['Bob', 'junior']]));
  assert.equal(text, '{\n  "version": 1,\n  "levels": {\n    "Bob": "junior",\n    "Dan": "senior",\n    "Zoe": "junior"\n  },\n  "note": {\n    "a": 1\n  }\n}\n');
  assert.equal(getSha(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a'); // git hash-object
});

// ---------- On GitHub ----------

// options: file (text), role, people, file permission, write(g) => Response
function setup(options = {}) {
  const g = {
    file: null, admin: true, permission: 'write', paths: ['crmatcher-database/team.json'], requested: [], calls: [], time: 1e12, fail: null,
    people: [['me', { admin: true, push: true }], ['Dan', { push: true }], ['maya', { push: true }], ['viewer', {}], ['robot', { push: true }, 'Bot']], ...options,
  };
  const pull = () => ({ number: 7, title: 'T', user: person('noa'), state: 'open', requested_reviewers: g.requested.map(login => person(login)) });
  const fetch = async (url, { method, body, headers, redirect }) => {
    const { pathname, searchParams } = new URL(url);
    g.calls.push({ method, url, body, redirect, status: null });
    const call = g.calls.at(-1);
    const answer = response => { call.status = response.status; return response; };
    const failure = await g.fail?.(pathname, method);
    if (failure === 'offline') throw new Error('offline');
    if (failure) return answer(failure);
    if (pathname === '/user') return json({ login: 'me' });
    if (pathname === '/user/installations') return json({ installations: g.permission === undefined ? [] : [{ id: 1, account: { login: 'Team' }, permissions: { pull_requests: 'write', ...(g.permission && { single_file: g.permission }) }, single_file_paths: g.paths }] });
    if (pathname === '/repos/team/app') return json({ permissions: { admin: g.admin } });
    if (pathname === '/repos/team/app/collaborators') {
      const all = g.people.map(([login, permissions, type]) => ({ ...person(login, type), permissions }));
      return json(all.slice((searchParams.get('page') - 1) * 100, searchParams.get('page') * 100));
    }
    if (pathname === '/repos/team/app/pulls') return json([pull()]);
    if (pathname.endsWith('/reviews')) return json([]);
    if (pathname.endsWith('/requested_reviewers')) { g.requested.push(...JSON.parse(body).reviewers); return json(pull(), 201); }
    if (pathname.endsWith('/pulls/7')) return json(pull());
    assert.equal(url, URL_OF_FILE);
    const sha = g.file === null ? null : getSha(Buffer.from(g.file));
    if (method === 'GET') {
      if (g.item) return answer(json(g.item));
      if (sha === null || !g.permission) return answer(json({}, 404));
      if (headers['If-None-Match'] === sha) return answer(new Response(null, { status: 304 }));
      return answer(json({ type: 'file', encoding: 'base64', content: Buffer.from(g.file).toString('base64').replace(/.{60}/g, '$&\n'), sha }, 200, { etag: sha }));
    }
    const input = JSON.parse(body);
    if (g.write) return answer(await g.write(g, input));
    if (sha && !input.sha) return answer(json({ message: 'Invalid request. "sha" wasn\'t supplied.' }, 422));
    if (sha && input.sha !== sha) return answer(json({ message: 'does not match' }, 409));
    g.file = String(Buffer.from(input.content, 'base64'));
    return answer(json({}, sha ? 200 : 201));
  };
  g.github = createGitHub({ clientId: 'x', fetch, now: () => g.time, store: { load: () => ({ accessToken: 'ghu_1' }), save() {}, clear() {} } });
  g.writes = () => g.calls.filter(call => call.method !== 'GET');
  g.open = async () => { await g.github.getPulls('team/app'); await g.github.getTeam('team/app'); return g; };
  g.openTeam = async () => { await g.open(); g.shown = await g.github.getPeople(); return g; };
  return g;
}
const levelsOf = ({ people }) => people.map(({ login, role, level }) => `${login} ${role} ${level}`);

test('reading the file: found, missing, not allowed, not understood', async () => {
  const get = async options => (await setup(options).open()).github.getTeam('team/app');
  assert.deepEqual(await get({ file: teamText({ Dan: 'senior', me: 'junior' }) }), { status: 'ok', admin: true, levels: { dan: 'senior', me: 'senior' } });
  assert.deepEqual(await get({ file: teamText({ Dan: 'senior' }), admin: false }), { status: 'ok', admin: false, levels: { dan: 'senior' } });
  for (const [options, status] of [
    [{}, 'none'],
    [{ permission: undefined }, 'none'], // GitHub does not say why
    [{ permission: null }, 'blocked'],
    [{ paths: ['other.json'] }, 'blocked'],
    [{ fail: pathname => pathname.includes('/contents/') && json({}, 403), permission: null }, 'blocked'],
    [{ fail: pathname => pathname.includes('/contents/') && json({}, 403) }, 'blocked'],
    [{ fail: pathname => pathname.includes('/contents/') && json({}, 451) }, 'blocked'],
    [{ file: 'oops' }, 'unreadable'],
    [{ item: [] }, 'unreadable'],
    [{ item: { type: 'file', encoding: 'none', content: '', sha: 'x' } }, 'unreadable'],
  ]) assert.deepEqual(await get(options), { status, admin: true, levels: null }, JSON.stringify(options));
});

test('the 2-minute check finds a new file, and an unchanged one costs a 304', async () => {
  const g = await setup({ admin: false, file: teamText({}) }).open();
  g.calls = [];
  assert.deepEqual((await g.github.checkTeam()).team.levels, {});
  assert.deepEqual(g.calls.map(call => call.status), [304]);
  g.file = teamText({ me: 'senior' });
  assert.deepEqual(await g.github.checkTeam(), { project: 'team/app', team: { status: 'ok', admin: false, levels: { me: 'senior' } } });
  g.file = null;
  assert.equal((await g.github.checkTeam()).team.status, 'none');
  g.file = teamText({});
  assert.equal((await g.github.checkTeam()).team.status, 'ok');
  g.github.signOut();
  assert.equal(await g.github.checkTeam(), null);
  // Not allowed: asked again only after half an hour
  const h = await setup({ permission: null }).open();
  h.calls = [];
  assert.equal(await h.github.checkTeam(), null);
  assert.deepEqual(h.calls, []);
  h.time += 31 * MINUTE;
  h.permission = 'read';
  h.file = teamText({});
  assert.equal((await h.github.checkTeam()).team.status, 'ok');
});

test('everyone is listed without bots, and only for a team leader', async () => {
  const g = await setup({ file: teamText({ dan: 'senior', gone: 'senior' }) }).openTeam();
  assert.deepEqual(levelsOf(g.shown), ['Dan write senior', 'maya write junior', 'me admin senior', 'viewer read junior']);
  const many = await setup({ people: Array.from({ length: 150 }, (_, i) => [`p${i}`, {}]) }).openTeam();
  assert.equal(many.shown.people.length, 150);
  await assert.rejects(setup({ admin: false }).openTeam(), /team leader/);
});

test('the first save makes the file, and the next one updates it', async () => {
  const g = await setup().openTeam();
  const result = await g.github.saveTeam({ Dan: 'senior', me: 'junior' }); // A team leader stays senior
  assert.deepEqual([result.saved, result.message, result.team], [true, 'Saved.', { status: 'ok', admin: true, levels: { dan: 'senior', me: 'senior' } }]);
  assert.equal(g.file, '{\n  "version": 1,\n  "levels": {\n    "Dan": "senior",\n    "me": "senior"\n  }\n}\n');
  const [{ method, url, body, redirect }] = g.writes();
  assert.deepEqual([method, url, redirect, Object.keys(JSON.parse(body))], ['PUT', URL_OF_FILE, 'error', ['message', 'content']]);
  assert.equal((await g.github.saveTeam({ maya: 'senior' })).saved, true);
  assert.deepEqual(Object.keys(JSON.parse(g.writes()[1].body)), ['message', 'content', 'sha']);
  assert.deepEqual(JSON.parse(g.file).levels, { Dan: 'senior', maya: 'senior', me: 'senior' });
  assert.equal((await g.github.saveTeam({ maya: 'senior' })).saved, true); // Nothing new, so nothing is sent
  assert.equal(g.writes().length, 2);
});

test('people who left and unknown fields stay in the file', async () => {
  const g = await setup({ file: teamText({ gone: 'senior' }, { colour: 'blue' }) }).openTeam();
  await g.github.saveTeam({ maya: 'junior' });
  assert.deepEqual(JSON.parse(g.file), { version: 1, levels: { gone: 'senior', maya: 'junior', me: 'senior' }, colour: 'blue' });
});

test('a file that changed in the meantime is not overwritten', async () => {
  const g = await setup({ file: teamText({ me: 'senior' }) }).openTeam();
  g.file = teamText({ me: 'senior', maya: 'senior' });
  const result = await g.github.saveTeam({ Dan: 'senior' });
  assert.match(result.message, /in the meantime/);
  assert.deepEqual([result.saved, g.writes().length, levelsOf(result.roster)[1]], [false, 0, 'maya write senior']);
  // After looking at it, a second save adds to the new file
  assert.equal((await g.github.saveTeam({ Dan: 'senior' })).saved, true);
  assert.deepEqual(JSON.parse(g.file).levels, { Dan: 'senior', maya: 'senior', me: 'senior' });

  // It changed in the last moment: GitHub answers 409, or 422 when there was no file before
  for (const file of [teamText({}), null]) {
    const h = await setup({ file }).openTeam();
    h.write = (all, input) => {
      h.write = null;
      h.file = teamText({ viewer: 'senior' });
      return json({ message: 'conflict' }, input.sha ? 409 : 422);
    };
    const late = await h.github.saveTeam({ Dan: 'senior' });
    assert.match(late.message, /in the meantime/);
    assert.deepEqual([late.saved, h.writes().length, h.file, levelsOf(late.roster).at(-1)], [false, 1, teamText({ viewer: 'senior' }), 'viewer read senior']);
  }
});

test('a file that cannot be read is replaced only after a clear yes', async () => {
  const g = await setup({ file: '{"version":2,"levels":{}}' }).openTeam();
  for (const replace of [undefined, false, 'yes', 1]) {
    const result = await g.github.saveTeam({ Dan: 'senior' }, replace);
    assert.deepEqual([result.saved, result.ask, g.writes().length], [false, true, 0]);
  }
  assert.equal((await g.github.saveTeam({ Dan: 'senior' }, true)).saved, true);
  assert.deepEqual(JSON.parse(g.file), { version: 1, levels: { Dan: 'senior', me: 'senior' } });
  // The yes was for the file that was shown, not for a newer one
  const h = await setup({ file: 'oops' }).openTeam();
  h.file = 'other';
  assert.match((await h.github.saveTeam({}, true)).message, /in the meantime/);
  assert.deepEqual([h.writes().length, h.file], [0, 'other']);
  // A folder with that name
  const k = await setup({ item: [] }).openTeam();
  assert.match((await k.github.saveTeam({}, true)).message, /something else/);
  assert.equal(k.writes().length, 0);
});

test('someone who is no longer a team leader cannot save', async () => {
  const g = await setup().openTeam();
  g.admin = false;
  const result = await g.github.saveTeam({ Dan: 'senior' });
  assert.match(result.message, /Only a team leader/);
  assert.deepEqual([result.saved, result.team.admin, g.writes().length], [false, false, 0]);
});

for (const [name, options, response, text] of [
  ['the permission is not approved', { permission: 'read' }, () => json({ message: 'Resource not accessible\n by integration' }, 403), /^GitHub refused saving crmatcher-database\/team\.json \(403: Resource not accessible by integration\)\. Nothing was saved\. .*approve CRMatcher's new permission/],
  ['GitHub refuses although it is approved', {}, () => json({ message: 'Resource not accessible by integration' }, 403), /^GitHub refused saving crmatcher-database\/team\.json \(403: Resource not accessible by integration\)\. Nothing was saved\.$/],
  ['the reason is unknown', { permission: undefined }, () => new Response('<html>', { status: 404 }), /\(404\)\. Nothing was saved\. Either/],
  ['the branch is protected (409)', {}, () => json({ message: 'Changes must be made through a pull request.' }, 409), /main branch/],
  ['the branch is protected (422)', {}, () => json({ message: 'Repository rule violations found' }, 422), /main branch/],
  ['the branch is protected (403)', {}, () => json({ message: 'Protected branch update failed' }, 403), /main branch/],
  ['GitHub limits requests', {}, () => json({}, 403, { 'retry-after': '60' }), /limiting/],
  ['the file is too large', {}, () => json({}, 413), /too large/],
  ['the sign-in is refused', {}, () => json({}, 401), /\(401\)\. Nothing was saved/],
  ['GitHub is down', {}, () => json({}, 503), /can't tell if this was saved.*looks the same/],
  ['the connection breaks', {}, () => { throw new Error('offline'); }, /can't tell if this was saved.*looks the same/],
]) {
  test(`a clear message when ${name}, without a second try`, async () => {
    const g = await setup({ ...options, write: response }).openTeam();
    const result = await g.github.saveTeam({ Dan: 'senior' });
    assert.match(result.message, text);
    assert.equal(/Nothing was saved/.test(result.message), !/can't tell/.test(result.message));
    assert.deepEqual([result.saved, g.writes().length, result.roster.people.length], [false, 1, 4]);
    assert.ok(g.github.isSignedIn());
  });
}

test('when reading is refused, it says why, nothing is sent and reviews work as without levels', async () => {
  const refuse = pathname => pathname.includes('/contents/') && json({ message: 'Resource not accessible by integration' }, 403);
  for (const [options, text] of [
    [{ permission: null }, /^GitHub refused reading crmatcher-database\/team\.json \(404\)\. .*approve CRMatcher's new permission on GitHub\.$/],
    [{ fail: refuse }, /^GitHub refused reading crmatcher-database\/team\.json \(403: Resource not accessible by integration\)\.$/],
  ]) {
    const g = await setup({ ...options, requested: ['jon'] }).openTeam();
    assert.equal(g.shown.status, 'blocked');
    assert.match(g.shown.problem, text);
    assert.equal((await g.github.saveTeam({ Dan: 'senior' }, true)).message, `${g.shown.problem} Nothing was saved.`);
    assert.equal(g.writes().length, 0);
    g.admin = false;
    assert.equal((await g.github.takeReview(7)).changed, true);
  }
  const g = await setup({ fail: pathname => pathname.endsWith('/collaborators') && json({ message: 'Must have push access' }, 403) }).open();
  await assert.rejects(g.github.getPeople(), /refused reading the people in this project \(403: Must have push access\)/);
});

test('being offline before a save says that nothing was saved', async () => {
  const g = await setup().openTeam();
  g.fail = () => 'offline';
  await assert.rejects(g.github.saveTeam({ Dan: 'senior' }), /internet connection\. Nothing was saved/);
  assert.equal(g.writes().length, 0);
});

test('a lost answer is compared with GitHub', async () => {
  const g = await setup({ write: (all, input) => { all.file = String(Buffer.from(input.content, 'base64')); throw new Error('offline'); } }).openTeam();
  assert.equal((await g.github.saveTeam({ Dan: 'senior' })).saved, true);
  assert.equal(g.writes().length, 1);
  const h = await setup({ write: all => { all.fail = () => 'offline'; throw new Error('offline'); } }).openTeam();
  const result = await h.github.saveTeam({ Dan: 'senior' });
  assert.match(result.message, /can't tell/);
  assert.ok(!/Nothing was saved/i.test(result.message));
  assert.deepEqual([result.saved, h.writes().length], [false, 1]);
  // Lost, and someone else saved at the same time
  const k = await setup({ write: all => { all.file = teamText({ maya: 'senior' }); throw new Error('offline'); } }).openTeam();
  assert.match((await k.github.saveTeam({ Dan: 'senior' })).message, /can't tell.*different now/);
});

test('two quick clicks save once, and signing out stops a save', async () => {
  const g = await setup().openTeam();
  const [first, second] = await Promise.allSettled([g.github.saveTeam({ Dan: 'senior' }), g.github.saveTeam({ Dan: 'senior' })]);
  assert.ok(first.value.saved);
  assert.equal(second.status, 'rejected');
  assert.equal(g.writes().length, 1);
  const h = await setup().openTeam();
  h.fail = () => { h.github.signOut(); return null; };
  await assert.rejects(h.github.saveTeam({ Dan: 'senior' }));
  assert.equal(h.writes().length, 0);
});

test('a save belongs to the project on the board', async () => {
  const g = await setup().openTeam();
  await g.github.getPulls('team/other').catch(() => {});
  await assert.rejects(g.github.saveTeam({ Dan: 'senior' }), /Open the team again/);
  assert.equal(g.writes().length, 0);
});

test('taking a review follows the newest levels on GitHub', async () => {
  for (const [requested, levels, admin, allowed, text] of [
    [['jon'], {}, false, false, /Only a senior/],
    [['jon', 'new'], {}, false, false, /Only a senior/],
    [['jon', 'sam'], { sam: 'senior' }, false, false, /Two other people/],
    [['sam'], { sam: 'senior' }, false, true],
    [[], {}, false, true],
    [['jon'], { me: 'senior' }, false, true],
    [['jon', 'new'], { me: 'senior' }, false, true],
    [['jon', 'new'], { me: 'junior' }, true, true], // A team leader is always senior
    [['jon', 'sam'], { sam: 'senior', me: 'senior' }, false, false, /Two other people/],
  ]) {
    const g = await setup({ admin, requested }).open();
    g.file = teamText(levels);
    const result = await g.github.takeReview(7);
    assert.deepEqual([result.changed, g.writes().length], [allowed, allowed ? 1 : 0], `${requested} ${JSON.stringify(levels)}`);
    assert.match(result.message, text || /^$/);
    assert.equal(result.team.status, 'ok');
  }
  // Without a file that can be used: two places for anyone
  for (const file of [null, 'oops']) {
    const g = await setup({ admin: false, requested: ['jon'], file }).open();
    assert.equal((await g.github.takeReview(7)).changed, true);
  }
  // Without an answer about the levels nothing is changed
  const g = await setup({ file: teamText({}) }).open();
  g.fail = pathname => pathname.includes('/contents/') && json({}, 500);
  await assert.rejects(g.github.takeReview(7), /500/);
  assert.equal(g.writes().length, 0);
});

// ---------- Found in a review of 1.0.5 ----------

test('a team leader who is not a senior in the file counts as senior, and Save is suggested', async () => {
  const g = await setup({ people: [['me', { admin: true }], ['maya', { admin: true }]], file: teamText({ me: 'senior', maya: 'junior' }) }).openTeam();
  assert.deepEqual(g.shown.people.map(({ login, level, unsaved }) => [login, level, unsaved]), [['maya', 'senior', true], ['me', 'senior', false]]);
  assert.equal((await g.github.getTeam('team/app')).levels.maya, 'senior');
  const { saved, roster } = await g.github.saveTeam({});
  assert.deepEqual([saved, roster.people.some(one => one.unsaved), JSON.parse(g.file).levels.maya], [true, false, 'senior']);
});

test('a late answer or save of another project does not disturb this one', async () => {
  const g = setup({ file: teamText({}) });
  let release;
  const other = new Promise(resolve => { release = resolve; });
  g.fail = (pathname, method) => {
    if (!pathname.startsWith('/repos/team/web')) return method === 'PUT' ? other.then(() => null) : null;
    if (pathname.endsWith('/pulls')) return json([]);
    if (pathname.endsWith('/collaborators')) return json([]);
    if (pathname.includes('/contents/')) return g.late ? other.then(() => json({}, 404)) : json({}, 404);
    return json({ full_name: 'Team/Web', permissions: { admin: true } });
  };
  g.late = true;
  const late = g.github.getTeam('team/web');
  await g.openTeam();
  const saving = g.github.saveTeam({ maya: 'senior' });
  await new Promise(resolve => setTimeout(resolve, 20));
  g.late = false;
  await g.github.getPulls('team/web');
  await g.github.getTeam('team/web');
  await g.github.getPeople();
  release();
  assert.equal((await saving).saved, true);
  await late;
  assert.equal((await g.github.checkTeam()).project, 'team/web');
  await assert.rejects(g.github.saveTeam({ maya: 'junior' }), /Unknown choice/); // The people of team/web, not of team/app
  assert.equal(g.writes().length, 1);
});

test('after a failed role request the 2-minute check asks again who is a team leader', async () => {
  const g = setup({ file: teamText({ me: 'junior' }) });
  g.fail = pathname => pathname === '/repos/team/app' && json({}, 502);
  await g.github.getPulls('team/app');
  await assert.rejects(g.github.getTeam('team/app'));
  await assert.rejects(g.github.checkTeam());
  g.fail = null;
  assert.deepEqual((await g.github.checkTeam()).team, { status: 'ok', admin: true, levels: { me: 'senior' } });
});

test('nothing is sent for a project that was renamed', async () => {
  const g = await setup().openTeam();
  g.fail = pathname => pathname === '/repos/team/app' && json({ full_name: 'team/new', permissions: { admin: true } });
  await assert.rejects(g.github.saveTeam({ maya: 'senior' }), /new name or owner.*Nothing was saved/);
  await assert.rejects(g.github.takeReview(7), /new name or owner/);
  assert.deepEqual(g.writes(), []);
});
