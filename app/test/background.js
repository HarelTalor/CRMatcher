'use strict';

// Opens the app with notifications on: closing hides it, updates install while it is hidden, and turning
// notifications off makes closing quit again. Shows a real icon near the clock for a few seconds.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { app, safeStorage } = require('electron');
const { start } = require('../src/app');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-background-')));
const file = path.join(app.getPath('userData'), 'settings.json');
fs.writeFileSync(file, JSON.stringify({ notifications: true, comeBackHidden: true }));

const starts = [], shown = [], quits = [];
const updater = Object.assign(new EventEmitter(), { checkForUpdates: async () => null, quitAndInstall: (...values) => quits.push(values) });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const settings = () => JSON.parse(fs.readFileSync(file, 'utf8'));

async function main() {
  const win = await start({
    version: '1.2.3', appId: 'io.github.hareltalor.crmatcher.check', clientId: 'Iv1.test', appSlug: 'x', args: ['app', '--updated'], updateDelay: 200,
    fetch: async () => { throw new Error('No requests in this test'); }, safeStorage, openExternal() {}, copyText() {},
    getUpdater: () => updater, autostart: { has: () => true, set: on => starts.push(on) }, showNotification: item => shown.push(item),
  });
  const js = code => win.webContents.executeJavaScript(code);
  await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  await pause(500);
  assert.ok(!win.isVisible());
  assert.equal(settings().comeBackHidden, false);
  assert.deepEqual(shown.map(item => item.title), ['CRMatcher is signed out']);
  console.log('ok  after an update while hidden, it comes back hidden, and says that it is signed out');

  app.emit('second-instance', {}, ['app', '--hidden']);
  assert.ok(!win.isVisible());
  app.emit('second-instance', {}, ['app']);
  assert.ok(win.isVisible());
  win.close();
  assert.ok(!win.isDestroyed() && !win.isVisible());
  console.log('ok  closing hides the window, and opening the app again shows it');

  app.emit('second-instance', {}, ['app']);
  updater.emit('update-downloaded', { version: '2.0.0' });
  await pause(400);
  assert.deepEqual(quits, []); // Someone is looking, so only the bar shows
  win.close();
  await pause(50);
  app.emit('second-instance', {}, ['app']); // Opened again in time
  await pause(400);
  assert.deepEqual(quits, []);
  win.close();
  await pause(400);
  assert.deepEqual(quits, [[true, true]]);
  assert.deepEqual([settings().triedUpdate, settings().comeBackHidden], ['2.0.0', true]);
  app.emit('second-instance', {}, ['app']);
  win.close();
  await pause(400);
  assert.equal(quits.length, 1);
  console.log('ok  an update installs only while hidden, and each version is tried once');

  app.emit('second-instance', {}, ['app']);
  assert.equal(await js('crmatcher.setNotifications("yes").then(() => "done", () => "refused")'), 'refused');
  assert.equal((await js('crmatcher.setStartWithWindows(false)')).startWithWindows, false);
  assert.equal((await js('crmatcher.setStartWithWindows(true)')).startWithWindows, true);
  assert.equal((await js('crmatcher.setNotifications(false)')).notifications, false);
  assert.deepEqual(starts, [false, true, false]);
  assert.equal(settings().notifications, false);
  console.log('ok  turning notifications off also removes the start with Windows');

  let quit = false;
  app.once('will-quit', event => { event.preventDefault(); quit = true; });
  win.close();
  await pause(200);
  assert.ok(win.isDestroyed() && quit);
  console.log('ok  with notifications off, closing the window quits');
}

const limit = setTimeout(() => { console.error('Took too long'); app.exit(1); }, 30000);
main().then(() => 0, error => { console.error(error); return 1; }).then(code => {
  clearTimeout(limit);
  app.exit(code);
});
