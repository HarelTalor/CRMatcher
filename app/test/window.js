'use strict';

// Runs the real window against a made-up GitHub. Nothing here goes to the internet.
// Pictures of the screens are saved in the folder "shots" beside "test".

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { powerMonitor, app, protocol, safeStorage } = require('electron');
const { start } = require('../src/app');
const { getSha } = require('../src/team');

app.setPath('userData', process.env.CRM_TEST_DATA || fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-test-')));
const shots = path.join(__dirname, '..', 'shots');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const user = (login, type = 'User') => ({ login, type, avatar_url: 'https://avatars.githubusercontent.com/u/' + login.length });
const PEOPLE = [['avi-t', { admin: true, push: true }], ['dan-l', { push: true }], ['maya-r', { push: true }], ['a-very-long-username-with-39-characters', { push: true }], ['viewer', { pull: true }], ['robot', { push: true }, 'Bot']];
const TITLES = ['Fix sign-in on slow connections', 'Add search to the orders page', 'תיקון יישור בטבלת הלקוחות', 'Move settings into their own page', '<img src=x onerror=alert(1)> in a title'];
const REVIEWS = [[['dan-l', 'APPROVED']], [['maya-r', 'CHANGES_REQUESTED']], [['noa-k', 'APPROVED'], ['yossi-b', 'APPROVED']], [['dan-l', 'COMMENTED']], [['dan-l', 'COMMENTED']]];
const fake = { approve: false, count: 5, token: 1, projects: ['my-team/my-project', 'my-team/website'], refuse: null, calls: [], opened: [], added: new Set(), permission: 'write', full: null, slow: 0, bodies: [], shown: [], admin: true, team: null, saves: [], starts: [], autostart: { has: () => true, set: on => fake.starts.push(on) } };

async function fakeFetch(url, options) {
  const { pathname, origin } = new URL(url);
  fake.calls.push(`${options.method} ${origin}${pathname}`);
  if (fake.refuse === 'offline') throw new Error('offline');
  if (pathname === '/login/device/code') return json({ device_code: 'd', user_code: 'WDJB-MJHT', expires_in: 900, interval: 0.1 });
  if (pathname === '/login/oauth/access_token') {
    const fields = new URLSearchParams(options.body);
    if (fields.get('grant_type') === 'refresh_token') {
      if (fake.refuse === 'refresh') return json({ error: 'bad_refresh_token' });
      fake.token++;
    } else if (!fake.approve) return json({ error: 'authorization_pending' });
    return json({ access_token: `ghu_secret${fake.token}`, refresh_token: `ghr_secret${fake.token}`, expires_in: 28800 });
  }
  if (options.headers.Authorization !== `Bearer ghu_secret${fake.token}` || fake.refuse === 'refresh') return json({}, 401);
  if (fake.refuse === 'once') { fake.refuse = null; return json({}, 401); }
  if (pathname === '/user') return json({ login: 'avi-t', name: 'Avi', avatar_url: '' });
  if (pathname === '/user/installations') return json({ installations: [{ id: 7, account: { login: 'my-team' }, permissions: { pull_requests: fake.permission, single_file: 'write' }, single_file_paths: ['crmatcher-database/team.json'] }] });
  if (pathname === '/user/installations/7/repositories') return json({ repositories: fake.projects.map((full_name, i) => ({ full_name, permissions: { admin: i === 0, push: true, pull: true } })) });
  if (pathname === '/repos/my-team/my-project') return json({ permissions: { admin: fake.admin, push: true } });
  if (pathname.endsWith('/collaborators')) return json(PEOPLE.map(([login, permissions, type]) => ({ ...user(login, type), permissions })));
  if (pathname.endsWith('/contents/crmatcher-database/team.json')) {
    if (fake.refuse === options.method) return json({ message: 'Resource not accessible <b>by</b> integration' }, 403);
    const sha = fake.team && getSha(Buffer.from(fake.team));
    if (options.method === 'GET') return fake.team === null ? json({}, 404) : json({ type: 'file', encoding: 'base64', content: Buffer.from(fake.team).toString('base64'), sha });
    const body = JSON.parse(options.body);
    fake.saves.push(body);
    await new Promise(resolve => setTimeout(resolve, fake.slow));
    if ((body.sha || null) !== sha) return json({}, sha ? 409 : 422);
    fake.team = String(Buffer.from(body.content, 'base64'));
    return json({}, 201);
  }
  const review = pathname.match(/pulls\/(\d+)\/reviews$/);
  if (review) return json((REVIEWS[(200 - review[1]) % 5] || []).map(([login, state]) => ({ user: user(login), state })));
  const change = pathname.match(/pulls\/(\d+)\/requested_reviewers$/);
  if (change && ['POST', 'DELETE'].includes(options.method)) {
    fake.bodies.push(options.body);
    await new Promise(resolve => setTimeout(resolve, fake.slow));
    if (fake.permission !== 'write') return json({}, 403);
    fake.added[options.method === 'POST' ? 'add' : 'delete'](Number(change[1]));
    return json(pullItem(200 - change[1]), options.method === 'POST' ? 201 : 200);
  }
  const single = pathname.match(/pulls\/(\d+)$/);
  if (single) return json(pullItem(200 - single[1]));
  if (pathname.endsWith('/events')) return json(fake.events || []);
  if (pathname.endsWith('/pulls')) return json([...(fake.extra || []), ...Array.from({ length: fake.count }, (_, i) => pullItem(i))]);
  return json({}, 404);
}

const started = Date.now();
function pullItem(i) {
  const number = 200 - i;
  const asked = i % 5 === 0 ? ['avi-t'] : i % 5 === 3 ? ['maya-r'] : i % 5 === 4 ? ['dan-l'] : [];
  if (fake.added.has(number)) asked.push('avi-t');
  if (fake.full === number) asked.push('dan-l', 'yossi-b');
  return {
    number, title: TITLES[i % 5], user: user('noa-k'), draft: false, state: 'open',
    created_at: new Date(started - i * 5 * 3600e3).toISOString(),
    updated_at: new Date(started - i * 5 * 3600e3).toISOString(),
    requested_reviewers: asked.map(login => user(login)),
  };
}

const updater = Object.assign(new EventEmitter(), { checks: 0, answer: async () => ({ isUpdateAvailable: false }), checkForUpdates() { this.checks++; return this.answer(); }, quits: 0, quitAndInstall() { this.quits++; } });

async function main() {
  const win = await start({
    version: '1.2.3',
    appId: 'io.github.hareltalor.crmatcher.check', autostart: fake.autostart, showNotification: item => { fake.shown.push(item); return fake.windows; }, updateDelay: 300, teamEvery: 0, isMuted: true, surpriseTest: { show() { fake.surprises = (fake.surprises || 0) + 1; }, longest: 0.6 }, pickSound: async () => fake.pick,
    clientId: 'Iv1.test', appSlug: 'crmatcher-test', fetch: fakeFetch, safeStorage,
    openExternal: url => fake.opened.push(url), copyText: async text => { if (fake.refuse === 'copy') throw new Error('no'); fake.copied = text; }, getUpdater: () => updater,
  });
  // Made-up profile pictures, so the page does not go to the internet for them
  protocol.handle('https', request => new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="hsl(${new URL(request.url).pathname.length * 67 + request.url.at(-1) * 50} 60% 55%)"/><circle cx="4" cy="3" r="1.6" fill="white"/><rect x="1.5" y="5" width="5" height="4" rx="2" fill="white"/></svg>`, { headers: { 'Content-Type': 'image/svg+xml' } }));
  const messages = [];
  const problems = [];
  console.error = (...values) => problems.push(values.join(' '));
  let toast;
  win.webContents.on('console-message', event => messages.push(event.message));
  const js = code => win.webContents.executeJavaScript(code, true);
  const until = async (code, what = code) => {
    for (let i = 0; i < 100; i++) {
      if (await js(code).catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${what}. Page says: ${await js('document.body.innerText')}`);
  };
  const click = id => js(`document.getElementById('${id}').click()`);
  const shown = id => `!!document.getElementById('${id}')?.checkVisibility()`;
  const lowContrast = () => js(`(() => { const lum = c => { const v = c.match(/[\\d.]+/g).slice(0, 3).map(x => (x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    return [...document.querySelectorAll('#rows *')].filter(e => e.checkVisibility() && [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())).map(e => { let b = e; while (b.parentElement && getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)') b = b.parentElement;
      const [x, y] = [lum(getComputedStyle(e).color), lum(getComputedStyle(b).backgroundColor)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }).sort((p, q) => p - q)[0]; })()`);
  const shot = async name => {
    if (await js(shown('board'))) assert.ok(await lowContrast() >= 4.5, name + ' has weak text');
    await new Promise(resolve => setTimeout(resolve, 150));
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const step = name => console.log(`ok  ${name}`);

  await until(shown('sign-in'));
  await js('document.fonts.ready.then(() => 1)');
  assert.equal(await js('document.fonts.load("700 16px \\"Playpen Sans Hebrew\\"", "אa").then(fonts => fonts.length)'), 2);
  assert.ok(await js('document.querySelector(".privacy").checkVisibility()'));
  await shot('1-sign-in');

  // The version, and looking for updates by hand
  const status = text => until(`document.getElementById("update-status").textContent === ${JSON.stringify(text)}`);
  assert.equal(await js('document.getElementById("version-text").textContent'), 'Version 1.2.3');
  assert.equal(await js('document.getElementById("update-status").textContent'), '');
  let finish;
  updater.answer = () => new Promise(resolve => { finish = resolve; });
  const before = updater.checks;
  await js('github.checkForUpdates(); document.getElementById("check-updates").click(); document.getElementById("check-updates").click()');
  await status('Checking…');
  assert.ok(await js('document.getElementById("check-updates").disabled'));
  assert.equal(updater.checks, before + 1);
  finish({ isUpdateAvailable: false });
  await status('You have the newest version.');
  await shot('15-version');
  updater.answer = async () => { throw new Error('offline'); };
  await click('check-updates');
  await status("Couldn't check for updates. Try again later.");
  let fail;
  updater.answer = async () => ({ isUpdateAvailable: true, downloadPromise: new Promise((resolve, reject) => { fail = reject; }) });
  await click('check-updates');
  await status('Downloading the new version…');
  fail(new Error('offline'));
  await status("Couldn't download the new version. Try again later.");
  updater.answer = async () => ({ isUpdateAvailable: false });
  await click('check-updates');
  await status('You have the newest version.');
  step('the version shows, and looking for updates by hand works');

  // The page is locked down
  assert.equal(await js('typeof require + typeof process + typeof module'), 'undefinedundefinedundefined');
  assert.equal(await js('fetch("https://api.github.com/zen").then(() => "sent", () => "blocked")'), 'blocked');
  await js('{ const s = document.createElement("script"); s.textContent = "window.hacked = 1"; document.head.append(s); }');
  assert.equal(await js('window.hacked'), undefined);
  await js('window.open("https://example.com"); window.open("http://github.com/x"); window.open("https://github.com.evil.com"); window.open("file:///C:/Windows/notepad.exe"); location.href = "https://example.com"; 1');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(fake.opened, []);
  assert.ok(win.webContents.getURL().startsWith('app://crmatcher/'));
  step('the page cannot use Node, the network, inline scripts or other sites');

  await click('sign-in');
  await until(shown('code-panel'));
  assert.equal(await js('document.getElementById("code").textContent'), 'WDJB-MJHT');
  assert.ok(await js('document.querySelector(".privacy").checkVisibility() && document.documentElement.scrollHeight <= innerHeight'), 'the code screen fits');
  await shot('2-code');
  // Someone may be using this computer: the page keeps its focus, so only the changes made below count
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await click('copy-open');
  toast = 'document.getElementById("toast").checkVisibility({ visibilityProperty: true }) && document.getElementById("toast").textContent === "Copied code"';
  await until(toast);
  await shot('13-copied');
  for (const id of ['code', 'copy']) {
    await until(`!(${toast})`);
    fake.copied = null;
    await click(id);
    await until(toast);
    assert.equal(fake.copied, 'WDJB-MJHT', id);
  }
  // By keyboard, and a second copy restarts the time: still there 3 seconds after the first
  await until(`!(${toast})`);
  fake.copied = null;
  win.focus();
  await js('document.getElementById("code").focus()');
  for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Return' });
  await until(toast);
  assert.equal(fake.copied, 'WDJB-MJHT');
  await new Promise(resolve => setTimeout(resolve, 1500));
  await click('copy');
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.ok(await js(toast));
  assert.equal(await js('document.querySelectorAll("[role=status].toast").length'), 1);
  // Away in the browser: it waits, and goes only after coming back
  await js('window.dispatchEvent(new Event("blur"))');
  await new Promise(resolve => setTimeout(resolve, 2700));
  assert.ok(await js(toast));
  await js('window.dispatchEvent(new Event("focus"))');
  await until(`!(${toast})`);
  fake.refuse = 'copy';
  await click('code');
  await until('document.getElementById("toast").textContent.startsWith("Couldn\'t copy")');
  assert.equal(await js('getSelection().toString().trim()'), 'WDJB-MJHT');
  assert.ok(await js('document.getElementById("toast").classList.contains("failed")'));
  await shot('14-copy-failed');
  fake.refuse = null;

  assert.equal(fake.copied, 'WDJB-MJHT');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(fake.opened, ['https://github.com/login/device']);
  step('the code is shown and copied, and only the GitHub code page opens');

  fake.approve = true;
  await until(`${shown('picker')} && document.querySelectorAll('#projects button').length === 2`);
  await shot('3-projects');
  assert.equal(await js('document.getElementById("install-link").href'), 'https://github.com/apps/crmatcher-test/installations/new');
  await js('document.querySelector("#projects button").click()');
  await until('document.querySelectorAll("#rows li").length === 5 && document.getElementById("checked").textContent !== ""');
  assert.ok(!await js('document.querySelector("#rows img[src=x]")'));
  assert.ok(await js('document.getElementById("rows").innerText.includes("<img src=x")'));
  assert.deepEqual(await js('[...document.querySelectorAll("#pull-197 .box:not(.pull)")].map(box => box.innerText.replace(/\\n/g, " ") + " " + box.className)'),
    ['dan-l Waiting for fixes box first fixes', 'maya-r Waiting for review box second waiting']);
  // dan-l commented and was asked again
  assert.equal(await js('document.querySelector("#pull-196 .first").innerText.replace(/\\n/g, " ") + document.querySelector("#pull-196 .first").className'), 'dan-l Waiting for reviewbox first waiting');
  assert.ok(await js('document.querySelector("#pull-200 .second").classList.contains("waiting")')); // the person signed in, asked on GitHub
  await until('[...document.querySelectorAll("#rows .face")].every(img => img.naturalWidth > 0)', 'author pictures');
  await shot('4-board');
  step('approving signs in, and picking a project shows its pull requests');

  // Zoom. Text may only be shortened where the page means it to be, and nothing may lie under the buttons.
  const factor = () => Math.round(win.webContents.getZoomFactor() * 100);
  const zoomTo = async percent => {
    await js(`github.setZoom(${percent})`);
    await until(`document.getElementById("zoom-reset").textContent === "${percent}%"`);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(factor(), percent);
  };
  const layout = () => js(`(() => {
    scrollTo(0, document.body.scrollHeight);
    const zoom = document.querySelector('.zoom').getBoundingClientRect(), problems = [];
    if (document.documentElement.scrollWidth > innerWidth) problems.push('wider than the window: ' + document.documentElement.scrollWidth + ' > ' + innerWidth);
    if (zoom.left < 0 || zoom.right > innerWidth || zoom.bottom > innerHeight) problems.push('zoom buttons outside');
    for (const e of document.querySelectorAll('.box, .button, .privacy, .code, .note, .title, .state, .act-note, #sign-in, .version, .version > *, .row-message, .ask, .role, .follow label, .follow label > *, .people li, .people li > *, .people label, #team p, .hint, .hint > *, .row-need, .row-need > *, .tab, .back, .screen-title h1')) {
      if (!e.checkVisibility()) continue;
      const r = e.getBoundingClientRect(), v = document.querySelector('.version').getBoundingClientRect();
      if (!e.closest('.version') && r.bottom > v.top + 0.5 && r.top < v.bottom - 0.5 && r.left < v.right && r.right > v.left) problems.push('over the version: ' + e.className + ' ' + (r.bottom - v.top));
      if (r.right > innerWidth + 1 || r.left < -1 || (!e.matches('.title') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline')) problems.push('cut off: ' + e.className + ' ' + e.innerText.slice(0, 30) + ' ' + e.scrollWidth + ' in ' + e.clientWidth + ', parent ' + e.parentElement.parentElement.parentElement.clientWidth);
      if (r.bottom > zoom.top && r.right > zoom.left && r.top < zoom.bottom) problems.push('under the buttons: ' + e.className);
    }
    scrollTo(0, 0);
    return problems;
  })()`);
  const checkLayouts = async name => {
    for (const size of [[1180, 860], [380, 480]]) {
      win.setSize(...size);
      for (const percent of [50, 100, 200]) {
        await zoomTo(percent);
        assert.deepEqual(await layout(), [], `${name} at ${percent}% in ${size}`);
      }
    }
    win.setSize(1180, 860);
    await zoomTo(100);
  };
  // The question about notifications
  await until(shown('ask'));
  const boxesIn = list => js(`[...document.querySelectorAll("#${list} li")].map(li => [...li.querySelectorAll("label")].map(label => (label.querySelector("input").checked ? "[x] " : "[ ] ") + label.innerText.replace(/\\s+/g, " ").trim()))`);
  assert.equal(await js('document.getElementById("my-role").textContent'), 'Team leader');
  assert.deepEqual(await boxesIn('ask-projects'), [['[x] my-team/my-project Team leader', '[x] Everything: also all reviews, and what is merged or closed'], ['[x] my-team/website Developer']]);
  await shot('18-question');
  await checkLayouts('question');
  assert.deepEqual(fake.starts, []);
  await js('document.querySelectorAll("#ask-projects input")[2].click()');
  await until('!document.querySelectorAll("#ask-projects input")[2].checked && !following[1].ticked');
  await click('ask-on');
  await until(`!(${shown('ask')})`);
  assert.deepEqual(fake.starts, [true]);
  const news = path.join(app.getPath('userData'), 'news.json');
  for (let i = 0; i < 60 && !fs.existsSync(news); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(news)).projects), ['my-team/my-project']);
  assert.deepEqual(fake.shown, []);
  fake.extra = [{ ...pullItem(0), number: 201, title: 'Brand <b>new</b>', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), requested_reviewers: [] }];
  for (let i = 0; i < 60 && !fake.shown.length; i++) {
    powerMonitor.emit('resume'); // Checks now, unless a check is still running
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual(fake.shown.map(({ title, body }) => [title, body]), [['noa-k opened a pull request', 'Brand <b>new</b>\n#201 in my-team/my-project']]);
  fake.shown[0].onClick();
  assert.equal(fake.opened.at(-1), 'https://github.com/my-team/my-project/pull/201');
  fake.extra = null;
  // The same check brings new levels to the board: dan and maya are juniors, so a senior is still needed
  const checkNow = async code => {
    for (let i = 0; i < 60 && !await js(code); i++) {
      powerMonitor.emit('resume');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(await js(code), code);
  };
  assert.ok(await js(`${shown('hint')} && ${shown('open-team')}`));
  fake.team = '{"version":1,"levels":{}}';
  await checkNow('document.getElementById("hint").hidden && !!document.querySelector("#pull-197 .row-need button")');
  fake.team = null;
  await checkNow('!document.getElementById("hint").hidden && !document.querySelector(".row-need")');
  step('the question turns notifications on, and a new pull request notifies');

  await click('open-settings');
  await until(`${shown('settings')} && document.querySelectorAll("#settings-projects input").length === 3`);
  assert.deepEqual(await js('["set-notifications", "set-start"].map(id => document.getElementById(id).checked)'), [true, true]);
  await shot('19-settings');

  // The line about the last check, and the test notification with the chosen sound
  const statusText = 'document.getElementById("check-status").textContent';
  await until(`/^Last check \\d\\d:\\d\\d, working\\.$/.test(${statusText})`);
  assert.ok(!await js(shown('windows-settings')));
  const test = async () => {
    const count = fake.shown.length;
    await click('test-notification');
    await until('!document.getElementById("test-notification").disabled && !!document.getElementById("test-result").textContent');
    assert.equal(fake.shown.length, count + 1);
    return [fake.shown.at(-1).title, fake.shown.at(-1).silent, await js('document.getElementById("test-result").textContent.split(".")[0]')];
  };
  assert.deepEqual(await test(), ['This is a test from CRMatcher', false, 'Sent']);
  await js('crmatcher.setSound("stadium-horn")');
  assert.deepEqual(await test(), ['This is a test from CRMatcher', true, 'Sent']);
  await js('crmatcher.setSound("default")');
  await click('windows-settings');
  await until('true');
  assert.equal(fake.opened.at(-1), 'ms-settings:notifications');
  fake.windows = Promise.resolve('Settings prevent the notification from being delivered. (-2143420143)');
  assert.equal((await test())[2], 'Windows did not take it');
  assert.ok((await js(statusText)).startsWith('Notifications from CRMatcher are turned off in Windows. Last check'));
  assert.ok(await js(shown('windows-settings')));
  await shot('34-off-in-windows');
  await checkLayouts('notifications turned off in Windows');

  // The window is closed to the clock, and someone takes the review and keeps it. Windows refuses at first.
  const mine = { ...pullItem(0), number: 202, title: 'Mine', user: user('avi-t'), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), requested_reviewers: [] };
  const checkUntil = async (check, what) => {
    for (let i = 0; i < 100 && !check(); i++) {
      powerMonitor.emit('resume');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(check(), what);
  };
  fake.extra = [mine];
  await checkUntil(() => JSON.parse(fs.readFileSync(news)).projects['my-team/my-project'].pulls[202], 'the new pull request is noticed');
  win.close();
  assert.ok(!win.isVisible());
  const at = new Date(Date.now() + 1000).toISOString();
  fake.events = [{ id: 1, event: 'review_requested', actor: user('dan-l'), requested_reviewer: user('dan-l'), created_at: at }];
  Object.assign(mine, { updated_at: at, requested_reviewers: [user('dan-l')] });
  const countBefore = fake.shown.length;
  const taken = () => fake.shown.slice(countBefore).filter(item => item.title === 'dan-l took the review of your pull request').length;
  await checkUntil(() => taken() >= 2, 'refused news is tried again');
  fake.windows = null;
  const tries = taken();
  await checkUntil(() => taken() > tries, 'and then shown');
  for (let i = 0; i < 10; i++) { powerMonitor.emit('resume'); await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(taken(), tries + 1);
  fake.shown.at(-1).onClick();
  assert.equal(fake.opened.at(-1), 'https://github.com/my-team/my-project/pull/202');
  win.show();
  assert.ok(!(await js(statusText)).includes('Windows'));

  fake.refuse = 'offline';
  await checkNow(`${statusText}.includes("GitHub can't be reached")`);
  await checkLayouts('notifications while offline');
  fake.refuse = null;
  await checkNow(`${statusText}.endsWith(", working.")`);
  const log = path.join(app.getPath('userData'), 'log.txt');
  const logText = fs.readFileSync(log, 'utf8');
  for (const line of ['check: working, projects: 1', 'windows: refused a notification, off', 'news: 1 found, 0 taken by Windows', 'news: 1 found, 1 taken by Windows', 'windows: takes notifications again', 'check: offline']) assert.ok(logText.includes(line), `${line} in ${logText}`);
  assert.ok(!/dan-l|avi-t|my-team|my-project|Mine|gh[ur]_/.test(logText), logText);
  fake.extra = fake.events = null;
  step('the last check, the test notification, a refusal by Windows, and a review taken while the window is closed');

  const list = () => js('[...document.getElementById("set-sound").options].map(option => option.text)');
  assert.deepEqual([(await list()).slice(0, 3), (await list()).length], [['Windows default', 'No sound', 'Dun dun duuun'], 6]);
  const chooseSound = id => js(`(() => { const box = document.getElementById('set-sound'); box.value = '${id}'; box.dispatchEvent(new Event('change')); })()`);
  await chooseSound('none');
  await until('document.getElementById("play-sound").disabled');
  // Picking "Try me" starts and saves nothing. Play starts it, and then the list goes back.
  const soundNow = () => js('Promise.all([document.getElementById("set-sound").value, github.getState().then(state => state.sound.chosen)])');
  await chooseSound('try-me');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([await soundNow(), fake.surprises], [['try-me', 'none'], undefined]);
  await click('open-projects');
  await click('open-settings');
  assert.deepEqual(await soundNow(), ['none', 'none']);
  assert.ok(await js('document.getElementById("play-sound").disabled'));
  await chooseSound('default');
  await until('!document.getElementById("play-sound").disabled');
  const shownBefore = fake.shown.length;
  await chooseSound('try-me');
  await js('document.getElementById("play-sound").click(); document.getElementById("play-sound").click()');
  await until('document.getElementById("set-sound").value === "default"');
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.deepEqual([await soundNow(), fake.surprises, fake.shown.length], [['default', 'default'], 1, shownBefore]);
  assert.match(fs.readFileSync(log, 'utf8'), /try me: closed after [\d.]+ s, too long/);
  await chooseSound('none');
  await until('document.getElementById("play-sound").disabled');
  await chooseSound('stadium-horn');
  await until('!document.getElementById("play-sound").disabled');
  fake.pick = path.join(app.getPath('userData'), 'broken.mp3');
  fs.writeFileSync(fake.pick, 'not a sound');
  await click('pick-sound');
  await until('document.getElementById("sound-error").textContent.startsWith("CRMatcher can\'t play this file")');
  assert.equal(await js('document.getElementById("set-sound").value'), 'stadium-horn');
  await checkLayouts('settings with a sound that does not play');
  // A long name with odd characters is only text
  fake.pick = path.join(app.getPath('userData'), 'שלום & a very long name for a sound that someone made at home.wav');
  fs.copyFileSync(path.join(__dirname, '../src/ui/sounds/dun-dun-duuun.wav'), fake.pick);
  await click('pick-sound');
  await until('document.getElementById("set-sound").value === "own" && !document.getElementById("sound-error").textContent');
  assert.equal((await list()).at(-1), 'שלום & a very long name for a sound that someone made at ho…');
  await shot('30-own-sound');
  await checkLayouts('settings');
  await js('document.querySelector("#board-screen .theme-button").click()');
  await shot('31-notifications-other-mode');
  await checkLayouts('settings in the other mode');
  await js('document.querySelector("#board-screen .theme-button").click()');
  await click('remove-sound');
  await until('document.getElementById("set-sound").value === "default" && document.getElementById("remove-sound").hidden');
  await js('document.querySelectorAll("#settings-projects input")[1].click()');
  await until('!following[0].everything');
  await click('set-start');
  await until('!document.getElementById("set-start").checked');
  await click('set-notifications');
  await until('document.getElementById("set-start").disabled');
  assert.deepEqual(fake.starts, [true, false, false]);
  assert.ok(!fs.existsSync(news)); // Turned off: nothing is remembered
  await click('settings-close');
  await until(`${shown('board')} && !(${shown('ask')})`);
  step('the settings change projects, everything, the start with Windows and notifications');

  // Take review: 199 has one reviewer, 196 has one and is used for the problems
  const boxes = number => js(`[...document.querySelectorAll("#pull-${number} .box:not(.pull)")].map(box => box.innerText.replace(/\\n/g, " ") + " | " + box.className)`);
  const button = number => `document.querySelector("#pull-${number} button")`;
  assert.equal(await js('localStorage.getItem("crmatcher_claims_v1")'), null);
  assert.ok(!await js('document.querySelector("#pull-200 button")')); // Asked by someone else, so no Release
  fake.slow = 300;
  await js(`${button(199)}.focus(); ${button(199)}.click(); ${button(199)}.click()`);
  assert.equal((await boxes(199))[1], 'Adding you… | box second free');
  assert.equal(await js(`${button(199)}.getAttribute("aria-disabled")`), 'true');
  await until('document.querySelector("#pull-199 .second.waiting")');
  assert.deepEqual(await boxes(199), ['maya-r Asked for changes | box first changes', 'Avi Waiting for review Release | box second waiting']);
  assert.deepEqual(fake.bodies, ['{"reviewers":["avi-t"]}']);
  assert.equal(await js('document.activeElement.innerText'), 'Release');
  await shot('16-taken');
  await click('refresh');
  await until('!loading && document.querySelector("#pull-199 .second button")', 'Release is still there after Refresh');
  await js(`${button(199)}.click()`);
  await until(`${button(199)}?.innerText === "Take review"`);
  assert.equal(fake.bodies.length, 2);
  assert.equal(await js('localStorage.getItem("crmatcher_taken_v1")'), '{}');
  // A refresh that started before the change must not undo what is shown
  await js(`${button(199)}.click(); load()`);
  await until('!loading && document.querySelector("#pull-199 .second button")?.innerText === "Release"');
  await js(`${button(199)}.click()`);
  await until(`${button(199)}?.innerText === "Take review"`);
  step('Take review and Release change GitHub, and show what it says');

  fake.slow = 0;
  fake.permission = 'read';
  const sent = fake.bodies.length;
  await js(`${button(199)}.click()`);
  await until('document.querySelector("#pull-199 .row-message")?.innerText.includes("approve the new permission")');
  assert.equal((await boxes(199))[1], 'Take review | box second free');
  assert.equal(fake.bodies.length, sent + 1);
  await shot('17-not-approved');
  await checkLayouts('message in a row');
  fake.permission = 'write';
  fake.full = 199;
  await js(`${button(199)}.click()`);
  await until('document.querySelector("#pull-199 .row-message")?.innerText.includes("Two other people")');
  assert.equal(fake.bodies.length, sent + 1);
  assert.ok(!await js(button(199)));
  fake.full = null;
  await click('refresh');
  await until('!loading && !document.querySelector(".row-message")');
  step('problems are explained in the row, and a full pull request is not changed');

  // Team: who is junior and who is senior
  const names = number => js(`[...document.querySelectorAll("#pull-${number} .box:not(.pull)")].map(box => (box.querySelector(".name") || box.lastChild).textContent)`);
  const radio = (login, level) => `[...document.querySelectorAll("#people input")].find(input => input.dataset.focus === "level ${level} ${login}")`;
  const people = () => js('[...document.querySelectorAll("#people li")].map(li => [...li.querySelectorAll(".who, .role, .changed, span.levels, label")].filter(e => e.checkVisibility()).map(e => e.innerText + (e.querySelector("input")?.checked ? " [x]" : "")).join(", "))');
  assert.deepEqual(await names(196), ['dan-l', 'Take review']);
  await shot('20-hint');
  await checkLayouts('hint');
  await click('hint-team');
  await until(`${shown('team')} && document.querySelectorAll("#people li").length === 5`);
  assert.deepEqual((await people()).slice(1, 4), ['avi-t, Team leader, Always senior', 'dan-l, Developer, Junior [x], Senior', 'maya-r, Developer, Junior [x], Senior']);
  assert.equal(await js('document.getElementById("team-status").textContent'), 'Nothing is saved yet.');
  await js(`${radio('dan-l', 'senior')}.click(); ${radio('viewer', 'senior')}.click()`);
  assert.equal((await people())[2], 'dan-l, Developer, Not saved, Junior, Senior [x]');
  assert.equal(await js('document.getElementById("team-status").textContent'), '2 changes are not saved yet.');
  // Someone who left the project takes their unsaved choice along
  const viewer = PEOPLE.splice(PEOPLE.findIndex(([login]) => login === 'viewer'), 1);
  await click('team-close');
  await click('open-team');
  await until('document.getElementById("team-status").textContent === "1 change is not saved yet."');
  PEOPLE.push(...viewer);
  await click('team-close');
  await click('open-team');
  await until('document.querySelectorAll("#people li").length === 5');
  await shot('21-team');
  await checkLayouts('team');
  // The arrow, Alt+Left, the other tabs and another project keep what was picked
  const tab = () => js('[...document.querySelectorAll(".tab[aria-current=page]")].map(e => e.id).join()');
  assert.equal(await tab(), 'open-team');
  assert.equal(await js('document.getElementById("team-back").getAttribute("aria-label")'), 'Back to my-team/my-project');
  const unsaved = async () => {
    await until('document.getElementById("open-team").textContent === "Team (not saved)"');
    await click('open-team');
    await until('document.getElementById("team-status").textContent === "1 change is not saved yet."');
    assert.equal((await people())[2], 'dan-l, Developer, Not saved, Junior, Senior [x]');
  };
  await click('team-back');
  assert.ok(await js(shown('board')));
  assert.equal(await tab(), 'open-projects');
  await unsaved();
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }))');
  assert.ok(await js(shown('board')));
  await unsaved();
  await click('open-settings');
  assert.deepEqual([await tab(), await js(`${shown('settings')} && !(${shown('team')})`)], ['open-settings', true]);
  await shot('27-notifications-tab');
  await checkLayouts('settings with a way back');
  await click('settings-back');
  assert.ok(await js(shown('board')));
  await unsaved();
  await click('open-projects');
  await until('document.querySelector("#projects button[aria-current]")?.textContent === "my-team/my-project"');
  assert.deepEqual([await tab(), await js(`${shown('picker')} && !(${shown('team')})`)], ['open-projects', true]);
  await shot('28-projects-tab');
  await checkLayouts('projects tab');
  await js('[...document.querySelectorAll("#projects button")].find(e => e.textContent === "my-team/website").click()');
  await until('!loading');
  assert.ok(await js('!document.getElementById("open-team").textContent.includes("not saved")'));
  await click('open-projects');
  await until('document.querySelector("#projects button[aria-current]")?.textContent === "my-team/website"');
  await js('[...document.querySelectorAll("#projects button")].find(e => e.textContent === "my-team/my-project").click()');
  await until('!loading && document.querySelectorAll("#rows li").length === 5');
  await unsaved();
  await shot('29-team-tab');
  // Closing keeps it too
  await click('team-close');
  assert.equal(await js('document.getElementById("open-team").textContent'), 'Team (not saved)');
  await click('open-team');
  await until('document.getElementById("team-status").textContent === "1 change is not saved yet."');
  assert.deepEqual(fake.saves, []);
  // GitHub refuses the save
  fake.refuse = 'PUT';
  await click('team-save');
  await until('document.getElementById("team-error").textContent.startsWith("GitHub refused saving crmatcher-database/team.json (403: Resource not accessible <b>by</b> integration). Nothing was saved.")');
  assert.equal(await js('document.getElementById("team-status").textContent'), '1 change is not saved yet.');
  await shot('26-save-refused');
  // The reason is still there after closing and opening
  await click('team-close');
  await click('open-team');
  await until('document.getElementById("team-status").textContent.startsWith("1 change")');
  assert.ok(await js('document.getElementById("team-error").textContent.startsWith("GitHub refused saving")'));
  await checkLayouts('refused save');
  // GitHub refuses the reading: the board works as without levels
  fake.refuse = 'GET';
  await click('team-close');
  await click('refresh');
  await until('!loading && document.getElementById("hint-text").textContent.includes("let CRMatcher read")');
  assert.deepEqual(await names(196), ['dan-l', 'Take review']);
  assert.ok(await js('document.getElementById("notice").hidden'));
  await click('hint-team');
  await until('document.getElementById("team-problem").textContent.startsWith("GitHub refused reading crmatcher-database/team.json (403: Resource")');
  await checkLayouts('refused reading');
  fake.refuse = null;
  await click('team-close');
  await click('open-team');
  await until('document.getElementById("team-problem").hidden && document.getElementById("team-status").textContent.startsWith("1 change")');
  // Someone else was faster
  fake.team = '{"version":1,"levels":{"maya-r":"senior"}}';
  await click('team-save');
  await until('document.getElementById("team-error").textContent.includes("in the meantime")');
  assert.deepEqual((await people()).slice(2, 4), ['dan-l, Developer, Not saved, Junior, Senior [x]', 'maya-r, Developer, Junior, Senior [x]']);
  assert.deepEqual(fake.saves, []);
  await checkLayouts('team with a message');
  await js(`${radio('maya-r', 'junior')}.click()`);
  await js('document.getElementById("team-save").click(); document.getElementById("team-save").click()');
  assert.ok(await js('[...document.querySelectorAll("#people input")].every(input => input.disabled)'));
  await until('document.getElementById("team-status").textContent === "Saved."');
  assert.equal(fake.saves.length, 1);
  assert.deepEqual(JSON.parse(fake.team), { version: 1, levels: { 'avi-t': 'senior', 'dan-l': 'senior', 'maya-r': 'junior' } });
  await click('people-link');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fake.opened.at(-1), 'https://github.com/my-team/my-project/settings/access');
  await click('team-close');
  await until(`${shown('board')} && !(${shown('hint')})`);
  assert.deepEqual([await names(200), await names(199), await names(197), await names(196)],
    [['dan-l', 'Avi'], ['maya-r', 'Take review'], ['maya-r', 'dan-l'], ['Take review', 'dan-l']]);
  await shot('22-levels');
  step('a team leader sets the levels, and the boxes follow them');

  fake.team = '{"version":9}';
  await click('refresh');
  await until(`!loading && ${shown('hint')}`);
  assert.deepEqual(await names(196), ['dan-l', 'Take review']);
  await click('hint-team');
  await until(shown('team-problem'));
  await click('team-save');
  await until(shown('team-replace'));
  assert.equal(fake.saves.length, 1);
  await shot('23-replace');
  await checkLayouts('replace question');
  await click('replace-no');
  assert.ok(!await js(shown('team-replace')));
  await click('team-save');
  await until(shown('team-replace'));
  await click('replace-yes');
  await until('document.getElementById("team-status").textContent === "Saved."');
  assert.deepEqual(JSON.parse(fake.team), { version: 1, levels: { 'avi-t': 'senior' } });
  await click('team-close');
  assert.deepEqual(await names(197), ['dan-l', 'maya-r']);
  assert.ok(await js('document.querySelector("#pull-197 .row-need").innerText.includes("A senior is still needed.")'));
  await shot('24-senior-needed');
  await checkLayouts('senior needed');
  await js('document.querySelector("#pull-197 .row-need button").click()');
  await until('document.querySelector("#pull-197 .second .name")?.innerText === "Avi" && !document.querySelector("#pull-197 .row-need")');
  assert.deepEqual(await names(197), ['dan-l', 'Avi']);
  await js('document.querySelector("#pull-197 .second button").click()');
  await until('!!document.querySelector("#pull-197 .row-need button")');
  step('a broken file is replaced only after a question, and a senior can join two juniors');

  // The same board for a junior
  fake.admin = false;
  fake.team = '{"version":1,"levels":{"dan-l":"senior"}}';
  await click('refresh');
  await until('!loading && document.getElementById("open-team").hidden');
  assert.deepEqual([await names(199), await names(196)], [['maya-r', 'Needs a senior'], ['Take review', 'dan-l']]);
  assert.ok(await js(`!document.querySelector("#pull-199 button") && !(${shown('hint')}) && ${shown('note-levels')}`));
  await shot('25-junior');
  await checkLayouts('junior');
  await click('open-settings');
  assert.ok(await js(`${shown('open-projects')} && !(${shown('open-team')})`));
  await shot('32-developer-tabs');
  await checkLayouts('settings of a developer');
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }))');
  assert.ok(await js(shown('board')));
  // The levels changed after the board was drawn: nothing is sent, and the board follows
  fake.team = '{"version":1,"levels":{}}';
  const asked = fake.bodies.length;
  await js('document.querySelector("#pull-196 button").click()');
  await until('document.querySelector("#pull-196 .row-message")?.innerText.includes("Only a senior")');
  assert.equal(fake.bodies.length, asked);
  assert.deepEqual(await names(196), ['dan-l', 'Needs a senior']);
  fake.admin = true;
  fake.team = null;
  await click('refresh');
  await until(`!loading && ${shown('hint')}`);
  step('a junior is offered only the first review');

  await js('document.querySelector("#rows .title").click()');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fake.opened.at(-1), 'https://github.com/my-team/my-project/pull/200');
  step('a title opens on GitHub');

  await js('document.querySelector("#board-screen .theme-button").click()');
  fake.count = 20;
  await click('refresh');
  await until('document.querySelectorAll("#rows li").length === 20 && document.getElementById("checked").textContent !== ""');
  assert.ok(await js('document.getElementById("rows").classList.contains("compact")'));
  updater.emit('update-downloaded', { version: '1.2.0', releaseNotes: '- Faster loading\n- <b>Not bold</b>' });
  await until(shown('update'));
  assert.ok(await js('document.getElementById("update").innerText.includes("Version 1.2.0 is ready")'));
  assert.ok(!await js('document.querySelector("#update-notes b")'));
  await shot('5-other-mode-many-update');
  await click('update-restart');
  await until('document.getElementById("update-restart").disabled');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(updater.quits, 1);
  step('long lists are compact, and the update bar shows and restarts');

  fake.refuse = 'once';
  await click('refresh');
  await until('!loading && document.getElementById("notice").hidden');
  assert.equal(fake.token, 2);
  const file = path.join(app.getPath('userData'), 'sign-in.bin');
  assert.ok(JSON.parse(safeStorage.decryptString(fs.readFileSync(file))).refreshToken === 'ghr_secret2');
  assert.ok(!fs.readFileSync(file).includes('secret'));
  assert.ok(!/gh[ur]_/.test(await js('document.documentElement.outerHTML + JSON.stringify({ ...localStorage, ...sessionStorage })')));
  step('tokens are renewed, encrypted on disk and never in the page');

  win.setSize(400, 800);
  await shot('6-narrow');
  assert.ok(await js('document.querySelectorAll("#rows .face:not([hidden])").length === 20'));
  await js('document.querySelector("#board-screen .theme-button").click()');
  await shot('7-narrow-other-mode');
  assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  win.setSize(1180, 860);

  const steps = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200];
  for (const percent of [110, 125, 150, 175, 200]) { await click('zoom-in'); await until(`zoom === ${percent}`); assert.equal(factor(), percent); }
  assert.ok(await js('document.getElementById("zoom-in").disabled'));
  await click('zoom-reset');
  await until('zoom === 100');
  for (const percent of [90, 80, 67, 50]) { await click('zoom-out'); await until(`zoom === ${percent}`); assert.equal(factor(), percent); }
  assert.ok(await js('document.getElementById("zoom-out").disabled'));
  const press = keyCode => win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['control'] });
  press('0'); await until('zoom === 100');
  press('='); await until('zoom === 110');
  press('-'); await until('zoom === 100');
  win.webContents.emit('zoom-changed', {}, 'in'); await until('zoom === 110');
  for (const odd of [99, 0, 500, '100', null]) assert.equal(await js(`github.setZoom(${JSON.stringify(odd)}).then(() => "done", () => "refused")`), 'refused');
  assert.equal(factor(), 110);
  assert.deepEqual(await js('zoomSteps'), steps);
  step('zoom steps, both ends, reset, keys and wheel work');
  await zoomTo(100);
  await checkLayouts('long list');
  fake.count = 5;
  await click('refresh');
  await until('document.querySelectorAll("#rows li").length === 5 && !loading');
  await checkLayouts('short list');
  await js('document.getElementById("update").hidden = true');
  await shot('10-board-with-zoom');
  step('nothing is cut off or covered at 50, 100 and 200 percent');

  await click('change-project');
  await until('document.querySelector("#projects button[aria-current]")');
  await click('picker-cancel');
  await until(shown('board'));
  assert.ok(fs.existsSync(log));
  fake.refuse = 'refresh';
  await click('refresh');
  await until(`${shown('connect-notice')} && ${shown('sign-in')}`);
  assert.ok(!fs.existsSync(file) && !fs.existsSync(log));
  step('a refused renewal goes back to sign-in and deletes the saved sign-in');

  fake.refuse = null;
  await click('sign-in');
  await until(shown('board'));
  fs.writeFileSync(log, 'x');
  await click('sign-out');
  await until(shown('sign-in'));
  assert.ok(!fs.existsSync(log));
  win.setSize(400, 800);
  await shot('9-sign-in-narrow');
  await checkLayouts('sign-in');
  await js('document.querySelector("#connect-screen .theme-button").click()');
  assert.equal(await js('document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")'), 'dark');
  await shot('8-sign-in-dark');
  fake.approve = false;
  await click('sign-in');
  await until(shown('code-panel'));
  await checkLayouts('code step');
  for (const size of [[1180, 860], [380, 480]]) {
    win.setSize(...size);
    for (const percent of [50, 100, 200]) {
      await zoomTo(percent);
      for (const refuse of [null, 'copy']) for (const id of ['code', 'copy', 'copy-open']) {
        fake.refuse = refuse;
        await js(`document.getElementById("${id}").scrollIntoView({ block: "center" })`);
        await js('document.getElementById("toast").textContent = ""');
        await click(id);
        await until('document.getElementById("toast").textContent !== ""');
        const covered = await js(`(() => { const r = e => e.getBoundingClientRect(), t = r(document.getElementById("toast"));
          const bad = [...document.querySelectorAll("#code, #code-panel .actions > *, .zoom, .version")].filter(e => { const o = r(e); return t.top < o.bottom && t.bottom > o.top && t.left < o.right && t.right > o.left; }).map(e => e.id || e.className);
          return t.left < 0 || t.right > innerWidth || t.top < 0 || t.bottom > innerHeight ? [...bad, "outside"] : bad; })()`);
        assert.deepEqual(covered, [], `pop-up after ${id} at ${percent}% in ${size}${refuse ? ', failed copy' : ''}`);
      }
    }
  }
  fake.refuse = null;
  win.setSize(1180, 860);
  await zoomTo(100);
  step('the pop-up covers nothing at 50, 100 and 200 percent');
  await shot('11-code-dark');
  win.setSize(400, 800);
  await click('copy');
  await until(toast);
  await shot('12-code-narrow');
  assert.ok(await js('document.getElementById("toast").getBoundingClientRect().bottom <= document.querySelector(".zoom").getBoundingClientRect().top'));
  await click('cancel');
  await until(shown('sign-in'));
  await js('document.querySelector("#connect-screen .theme-button").click()');
  win.setSize(1180, 860);
  await zoomTo(125); // restart.js looks for this
  assert.ok(!fs.existsSync(file));
  step('signing in again and signing out works');

  const odd = fake.calls.filter(call => !/^(GET https:\/\/api\.github\.com\/|POST https:\/\/github\.com\/login\/|(POST|DELETE) https:\/\/api\.github\.com\/repos\/my-team\/my-project\/pulls\/(199|197)\/requested_reviewers$|PUT https:\/\/api\.github\.com\/repos\/my-team\/my-project\/contents\/crmatcher-database\/team\.json$)/.test(call));
  assert.deepEqual(odd, []);
  assert.deepEqual(problems.filter(text => text.startsWith('Check for news') && !text.includes('Could not reach GitHub') && !text.includes('sign')), []);
  assert.ok(fake.bodies.every(body => body === '{"reviewers":["avi-t"]}'));
  console.log(`Page messages: ${JSON.stringify(messages)}`);
}

const limit = setTimeout(() => { console.error('Took too long'); app.exit(1); }, 120000);
main().then(() => 0, error => { console.log(error); return 1; }).then(code => { clearTimeout(limit); app.exit(code); });
