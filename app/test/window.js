'use strict';

// Runs the real window against a made-up GitHub. Nothing here goes to the internet.
// Pictures of the screens are saved in the folder "shots" beside "test".

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { app, protocol, safeStorage } = require('electron');
const { start } = require('../src/app');

app.setPath('userData', process.env.CRM_TEST_DATA || fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-test-')));
const shots = path.join(__dirname, '..', 'shots');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const user = (login, type = 'User') => ({ login, type, avatar_url: 'https://avatars.githubusercontent.com/u/' + login.length });
const TITLES = ['Fix sign-in on slow connections', 'Add search to the orders page', 'תיקון יישור בטבלת הלקוחות', 'Move settings into their own page', '<img src=x onerror=alert(1)> in a title'];
const REVIEWS = [[['dan-l', 'APPROVED']], [['maya-r', 'CHANGES_REQUESTED']], [['noa-k', 'APPROVED'], ['yossi-b', 'APPROVED']], [['dan-l', 'COMMENTED']], [['dan-l', 'COMMENTED']]];
const fake = { approve: false, count: 5, token: 1, projects: ['my-team/my-project', 'my-team/website'], refuse: null, calls: [], opened: [] };

async function fakeFetch(url, options) {
  const { pathname, origin } = new URL(url);
  fake.calls.push(`${options.method} ${origin}${pathname}`);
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
  if (pathname === '/user/installations') return json({ installations: [{ id: 7 }] });
  if (pathname === '/user/installations/7/repositories') return json({ repositories: fake.projects.map(full_name => ({ full_name })) });
  const review = pathname.match(/pulls\/(\d+)\/reviews$/);
  if (review) return json(REVIEWS[(200 - review[1]) % 5].map(([login, state]) => ({ user: user(login), state })));
  if (pathname.endsWith('/pulls')) {
    return json(Array.from({ length: fake.count }, (_, i) => ({
      number: 200 - i, title: TITLES[i % 5], user: user('noa-k'), draft: false,
      created_at: new Date(Date.now() - i * 5 * 3600e3).toISOString(),
      requested_reviewers: i % 5 === 0 ? [user('avi-t')] : i % 5 === 3 ? [user('maya-r')] : i % 5 === 4 ? [user('dan-l')] : [],
    })));
  }
  return json({}, 404);
}

const updater = Object.assign(new EventEmitter(), { checks: 0, answer: async () => ({ isUpdateAvailable: false }), checkForUpdates() { this.checks++; return this.answer(); }, quits: 0, quitAndInstall() { this.quits++; } });

async function main() {
  const win = await start({
    version: '1.2.3',
    clientId: 'Iv1.test', appSlug: 'crmatcher-test', fetch: fakeFetch, safeStorage,
    openExternal: url => fake.opened.push(url), copyText: async text => { if (fake.refuse === 'copy') throw new Error('no'); fake.copied = text; }, getUpdater: () => updater,
  });
  // Made-up profile pictures, so the page does not go to the internet for them
  protocol.handle('https', request => new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="hsl(${new URL(request.url).pathname.length * 67 + request.url.at(-1) * 50} 60% 55%)"/><circle cx="4" cy="3" r="1.6" fill="white"/><rect x="1.5" y="5" width="5" height="4" rx="2" fill="white"/></svg>`, { headers: { 'Content-Type': 'image/svg+xml' } }));
  const messages = [];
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
  await click('copy-open');
  // Someone may be using this computer: only the focus changes made below count
  await js(`for (const type of ["blur", "focus"]) window.addEventListener(type, event => { if (event.isTrusted) event.stopImmediatePropagation(); }, true)`);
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

  await js('document.querySelector("#rows button.box").click()');
  await until('document.getElementById("rows").innerText.includes("Taken by you")');
  await js('document.querySelector("#rows .title").click()');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fake.opened.at(-1), 'https://github.com/my-team/my-project/pull/200');
  step('Take review works, and a title opens on GitHub');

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
    for (const e of document.querySelectorAll('.box, .button, .privacy, .code, .note, .title, .state, .act-note, #sign-in, .version, .version > *')) {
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
  fake.refuse = 'refresh';
  await click('refresh');
  await until(`${shown('connect-notice')} && ${shown('sign-in')}`);
  assert.ok(!fs.existsSync(file));
  step('a refused renewal goes back to sign-in and deletes the saved sign-in');

  fake.refuse = null;
  await click('sign-in');
  await until(shown('board'));
  await click('sign-out');
  await until(shown('sign-in'));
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

  const odd = fake.calls.filter(call => !/^(GET https:\/\/api\.github\.com\/|POST https:\/\/github\.com\/login\/)/.test(call));
  assert.deepEqual(odd, []);
  console.log(`Page messages: ${JSON.stringify(messages)}`);
}

const limit = setTimeout(() => { console.error('Took too long'); app.exit(1); }, 60000);
main().then(() => 0, error => { console.error(error); return 1; }).then(code => { clearTimeout(limit); app.exit(code); });
