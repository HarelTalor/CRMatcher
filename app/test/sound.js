'use strict';

// The sounds of notifications in the real app, muted: the list, someone's own file, and what plays when.
// More files to try can be given as arguments: electron test/sound.js a.mp3 b.ogg

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, safeStorage, screen, session } = require('electron');
const { start } = require('../src/app');
const { FUNNY, createSounds } = require('../src/sounds');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-sound-'));
app.setPath('userData', data);
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ notifications: true }));
const settings = () => JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const shown = [], opened = [], covers = [];
let pickedFile = null;

const logged = [];

async function main() {
  const win = await start({
    version: '1.2.3', appId: 'io.github.hareltalor.crmatcher.check', clientId: 'Iv1.test', appSlug: 'x', args: ['app', '--hidden'],
    fetch: async () => { throw new Error('No requests in this test'); }, safeStorage, openExternal: url => opened.push(url), copyText() {}, getUpdater: () => null,
    autostart: { has: () => true, set() {} }, showNotification: item => shown.push(item), pickSound: async () => pickedFile, isMuted: true,
    surpriseTest: { show: cover => covers.push(cover), longest: 11, log: text => logged.push(text) }, // Made, but not shown over someone's work
  });
  const js = code => win.webContents.executeJavaScript(code, true);
  await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  await pause(300);
  const call = (name, ...values) => js(`crmatcher.${name}(${values.map(value => JSON.stringify(value)).join()}).then(value => ({ value }), error => ({ error: error.message }))`);
  const sound = async () => (await call('getState')).value.sound;

  assert.deepEqual([shown[0].title, shown[0].silent], ['CRMatcher is signed out', false]);
  assert.equal((await sound()).chosen, 'default');
  assert.equal((await call('playSound')).value, undefined);
  assert.deepEqual([shown[1].title, shown[1].silent], ['This is how CRMatcher sounds', false]);
  // Choices from an earlier version of 1.0.6
  for (const [saved, now] of [['air-horn', 'stadium-horn'], ['duck', 'default'], ['sad-trombone', 'default'], ['own', 'default'], [undefined, 'default'], ['none', 'none']]) {
    assert.equal(createSounds({ settings: { get: key => key === 'sound' ? saved : null }, file: path.join(data, 'no.wav') }).get(), now);
  }
  console.log('ok  Windows plays its own sound at first, and Play shows a sample');

  assert.equal((await call('setSound', 'none')).value.sound.chosen, 'none');
  assert.equal((await call('playSound')).value, null);
  assert.equal(shown.length, 2);
  for (const bad of ['own', '../settings.json', 'constructor', 'crickets', 'try-me', null, { id: 'try-me' }]) assert.equal((await call('setSound', bad)).error, 'Unknown choice.');
  assert.equal((await sound()).chosen, 'none');
  console.log('ok  no sound stays quiet, and unknown choices are refused');

  await call('setZoom', 150);
  for (const { id } of FUNNY) {
    await call('setSound', id);
    const { value, error } = await call('playSound');
    assert.ok(value && value.seconds > 1 && value.seconds <= 2.1 && value.peak > 0.08 && value.peak < 0.3, `${id}: ${error || JSON.stringify(value)}`);
    assert.equal(BrowserWindow.getAllWindows().length, 1); // The player closes
    assert.equal(Math.round(win.webContents.getZoomFactor() * 100), 150); // Same origin, but the zoom stays
    console.log(`    ${id}: ${value.seconds.toFixed(2)} s`);
  }
  assert.ok(!win.isVisible());
  console.log('ok  every funny sound plays to its end while the window is hidden');

  // "Try me": every way to close it, and problems inside it
  await call('setSound', 'dun-dun-duuun');
  const wait = async check => { for (let i = 0; i < 200 && !check(); i++) await pause(25); assert.ok(check(), String(check)); };
  await call('tryMe');
  assert.equal(covers.length, 0); // Nobody sees the window, so nothing covers the screen
  win.showInactive();
  // No internet in this test, so this is also what people see when YouTube can't be reached
  let requests = 0, isStandIn = false;
  // A stand-in for YouTube's script and player, without internet: the player "plays" a second after it loaded
  session.fromPartition('surprise').protocol.handle('https', ({ url }) => new URL(url).pathname === '/iframe_api'
    ? new Response(`window.YT = { PlayerState: { PLAYING: 1 }, Player: class { constructor(id, { videoId, events }) {
        const frame = document.createElement('iframe');
        frame.id = id; frame.src = 'https://www.youtube.com/embed/' + videoId;
        frame.onload = () => { for (const wait of [1000, 2500]) setTimeout(() => events.onStateChange({ data: 1 }), wait); };
        document.getElementById(id).replaceWith(frame);
      } } }; onYouTubeIframeAPIReady();`, { headers: { 'Content-Type': 'text/javascript' } })
    : new Response('<body style="background:#246">video', { headers: { 'Content-Type': 'text/html' } }));
  const apart = session.fromPartition('surprise');
  apart.webRequest.onBeforeRequest(({ url }, callback) => { requests += !url.startsWith('app:'); callback({ cancel: !isStandIn && !url.startsWith('app:') }); });
  const tryMe = async (action, { min = 0, max = 1500 } = {}) => {
    const count = covers.length;
    const done = call('tryMe'), again = call('tryMe'); // Two quick clicks
    await wait(() => covers.length > count);
    const from = Date.now();
    const cover = covers.at(-1);
    await action(cover);
    const { value } = await done;
    await again;
    const took = Date.now() - from;
    assert.ok(cover.isDestroyed() && took >= min && took <= max, `${took} ms`);
    assert.equal(covers.length, count + 1);
    assert.equal(value.sound.chosen, 'dun-dun-duuun'); // Back to the choice from before
    assert.equal(BrowserWindow.getAllWindows().length, 1);
  };
  // off-screen.js moves the window away, so look at where the app wanted it
  const placed = [];
  const { setBounds } = BrowserWindow.prototype;
  BrowserWindow.prototype.setBounds = function (bounds) { placed.push(bounds); return setBounds.call(this, bounds); };
  const inside = (cover, code) => cover.webContents.executeJavaScript(code, true);
  await tryMe(async cover => { // Closes by itself

    assert.ok(cover.isAlwaysOnTop() && !cover.webContents.getLastWebPreferences().preload);
    const area = screen.getDisplayMatching(win.getBounds()).bounds, box = placed[0];
    assert.ok(Math.abs(box.width - area.width) <= 2 && Math.abs(box.height - area.height) <= 2 && box.x === area.x && box.y === area.y, JSON.stringify([box, area]));
    assert.ok(await inside(cover, 'document.querySelector("h1").checkVisibility() && document.querySelectorAll(".shape").length === 44')); // At once
    assert.deepEqual(await inside(cover, `(() => { const box = document.querySelector('h1').getBoundingClientRect();
      return [box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, document.querySelectorAll('.shape').length, typeof crmatcher, localStorage.length]; })()`), [true, 44, 'undefined', 0]);
    // YouTube's rules: nothing over the player, and it is at least 480 wide. Checked with an empty box in its place.
    const size = cover.getBounds();
    for (const [width, height] of [[1280, 720], [1366, 768], [1920, 1080], [1080, 1700]]) {
      cover.setBounds({ ...size, width, height });
      await pause(80);
      const seen = await inside(cover, `(() => { document.body.className = ''; if (!document.getElementById('player')) { const box = document.createElement('div'); box.id = 'player'; document.body.append(box); }
        const [player, title, foot] = ['#player', 'h1', 'footer'].map(name => document.querySelector(name).getBoundingClientRect());
        const around = [title.bottom <= player.top, foot.top >= player.bottom, player.width >= 480, title.left >= 0 && title.right <= innerWidth, foot.bottom <= innerHeight, [...document.querySelectorAll('.shape')].every(shape => getComputedStyle(shape).zIndex < getComputedStyle(document.getElementById('player')).zIndex)];
        document.getElementById('player').remove(); document.body.className = 'alone'; return around; })()`);
      assert.deepEqual(seen, [true, true, true, true, true, true], `${width}x${height}`);
    }
    cover.setBounds(size);
    const isCalm = process.argv.includes('--calm');
    assert.equal(await inside(cover, 'document.getAnimations().length > 0 && !isCalm'), !isCalm);
    assert.ok(await inside(cover, `(async () => { const horn = new Audio('sounds/dj-air-horn.wav'); await horn.play(); return horn.duration > 1.5 && !horn.error; })()`)); // The page may play it
    await wait(() => requests > 0);
    await pause(700);
    assert.equal(await inside(cover, 'document.body.className'), 'alone');
    const shots = path.join(__dirname, '..', 'shots');
    fs.mkdirSync(shots, { recursive: true });
    const picture = await cover.webContents.capturePage();
    if (!picture.isEmpty()) fs.writeFileSync(path.join(shots, '33-try-me.png'), picture.toPNG());
  }, { min: 7000, max: 9500 });
  isStandIn = true;
  await tryMe(async cover => { // With the video: 6 seconds from the moment it plays
    await pause(2200);
    assert.deepEqual(await inside(cover, '[isPlaying, document.body.className, document.getElementById("player").tagName, document.getElementById("player").src]'), [true, '', 'IFRAME', 'https://www.youtube.com/embed/dQw4w9WgXcQ']);
  }, { min: 6500, max: 8500 });
  isStandIn = false;
  await tryMe(cover => cover.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
  await tryMe(cover => { inside(cover, 'document.body.click()').catch(() => {}); });
  await tryMe(async cover => {
    for (const other of ['https://www.youtube.com/', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://example.com/?v=dQw4w9WgXcQ']) await inside(cover, `window.open(${JSON.stringify(other)}); 0`);
    assert.deepEqual(opened, []);
    inside(cover, 'document.getElementById("video").click()').catch(() => {});
  });
  assert.deepEqual(opened, ['https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
  await tryMe(cover => cover.webContents.forcefullyCrashRenderer());
  await tryMe(cover => { inside(cover, 'for (;;);').catch(() => {}); }, { min: 7000, max: 12500 }); // The page hangs
  assert.equal(await js('document.title'), 'CRMatcher'); // The app itself still works
  const reasons = logged.filter(text => text.startsWith('try me: closed')).map(text => text.split(' s, ')[1]);
  assert.deepEqual(reasons.slice(0, 6), ['time, without the video', 'time, with the video', 'Esc', 'click', 'opened the video', 'crashed']);
  assert.ok(['not responding', 'too long'].includes(reasons[6]), reasons[6]);
  assert.equal(shown.length, 2);
  win.hide();
  console.log(`ok  Try me closes in every way, runs once at a time, and opens only the video (${screen.getAllDisplays().length} screen, ${screen.getPrimaryDisplay().scaleFactor * 100}%${process.argv.includes('--calm') ? ', less motion' : ''})`);

  // Someone's own file
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-picked-'));
  const put = (name, bytes) => { pickedFile = path.join(folder, name); fs.writeFileSync(pickedFile, bytes); };
  const duck = fs.readFileSync(path.join(__dirname, '../src/ui/sounds/dun-dun-duuun.wav'));
  const refused = async pattern => {
    const { error } = await call('pickSound');
    assert.match(error || 'no error', pattern);
    assert.ok(!error.includes(folder) && !error.includes('Temp'), error);
    assert.equal((await sound()).chosen, before.chosen);
    assert.equal((await sound()).own, before.own);
  };
  let before = await sound();
  pickedFile = null;
  assert.equal((await call('pickSound')).value.sound.chosen, before.chosen); // Closed the picker
  put('broken.mp3', 'this is not a sound'); await refused(/can't play this file/);
  put('empty.wav', ''); await refused(/can't play this file/);
  put('duck.exe', duck); await refused(/can't play this file/);
  put('large.wav', Buffer.alloc(10_000_001)); await refused(/too large\. The limit is 10 MB/);
  pickedFile = path.join(folder, 'gone.wav'); await refused(/couldn't read, save/);
  assert.ok(!fs.existsSync(path.join(data, 'my-sound.wav')));

  put('<b>שלום</b> & duck 🦆.WAV'.replace(/[<>/]/g, ''), duck);
  before = (await call('pickSound')).value.sound;
  assert.deepEqual([before.chosen, before.own], ['own', path.basename(pickedFile)]);
  assert.ok(fs.existsSync(pickedFile)); // Only read
  assert.equal(settings().ownSound, path.basename(pickedFile));
  assert.ok(!JSON.stringify(settings()).includes('crmatcher-picked'));
  assert.ok((await call('playSound')).value.seconds > 1);
  put('broken.wav', 'no'); await refused(/can't play/); // The one from before stays
  assert.ok((await call('playSound')).value.seconds > 1);

  const long = Buffer.alloc(44 + 8 * 44100, 0);
  duck.copy(long, 0, 0, 44);
  long.writeUInt32LE(long.length - 8, 4); long.writeUInt32LE(long.length - 44, 40);
  for (let i = 44; i < long.length; i += 2) long.writeInt16LE(Math.round(3000 * Math.sin(i / 20)), i);
  put('long.wav', long);
  assert.equal((await call('pickSound')).value.sound.own, 'long.wav');
  assert.equal((await call('playSound')).value.seconds, 5);
  for (const extra of process.argv.slice(2).filter(name => /\.(mp3|ogg|m4a)$/.test(name))) {
    pickedFile = path.resolve(extra);
    const { value, error } = await call('pickSound');
    const played = (await call('playSound')).value;
    assert.ok(value?.sound.own === path.basename(extra) && played.seconds > 0.5 && played.peak > 0.01, `${extra}: ${error}`);
    console.log(`    ${path.extname(extra)}: ${played.seconds.toFixed(2)} s`);
  }
  console.log('ok  an own sound is copied, cut after 5 seconds, and bad files change nothing');

  // News while a file is being read does not disturb it
  const picking = call('pickSound');
  await pause(20);
  const during = call('playSound');
  assert.equal((await picking).error, undefined);
  assert.ok((await during).value.seconds > 0);

  // A newer sound stops the one that plays
  const first = call('playSound');
  await pause(300);
  await call('setSound', 'stadium-horn');
  assert.ok((await call('playSound')).value.seconds > 1);
  assert.equal((await first).value, null);

  await call('setSound', 'own');
  const { rmSync } = fs;
  fs.rmSync = name => { throw Object.assign(new Error(`EPERM: ${name}`), { code: 'EPERM' }); };
  assert.equal((await call('removeSound')).error, "CRMatcher couldn't read, save or remove this file.");
  fs.rmSync = rmSync;
  assert.deepEqual((await call('removeSound')).value.sound, { chosen: 'default', funny: FUNNY, own: null });
  assert.ok(!fs.existsSync(path.join(data, 'my-sound.wav')));
  assert.equal(await js('fetch("/own-sound").then(() => "read", () => "refused")'), 'refused'); // The page may not load sounds
  assert.equal(shown.length, 2);
  console.log('ok  one sound at a time, and removing deletes the copy');
  fs.rmSync(folder, { recursive: true });
}

const limit = setTimeout(() => { console.error('Took too long'); app.exit(1); }, 100000);
main().then(() => 0, error => { console.error(error); return 1; }).then(code => { clearTimeout(limit); app.exit(code); });
