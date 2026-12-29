'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { clean } = require('./news');

// The sound of a notification. Windows plays 'default' by itself. The app plays the funny ones (made by
// tools/sounds.mjs) and a person's own one, in a small window that never shows.
const FUNNY = [{ id: 'dun-dun-duuun', name: 'Dun dun duuun' }, { id: 'stadium-horn', name: 'Stadium horn' }, { id: 'dj-air-horn', name: 'DJ air horn' }];
const OLD_NAMES = { 'air-horn': 'stadium-horn' }; // From the first test version of 1.0.6
const TYPES = ['.wav', '.mp3', '.ogg', '.m4a'];
const MAX_BYTES = 10 * 1000 * 1000;
const MAX_SECONDS = 5;
const NOT_A_SOUND = "CRMatcher can't play this file. Try another wav, mp3, ogg or m4a file.";

// The player may only run its own script and load sounds from the app
const PLAYER_POLICY = "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// file: where the first seconds of someone's own sound are kept. pickFile: async win => path or null.
function createSounds({ settings, file, pickFile, isMuted, playerUrl }) {
  const windows = new Map(); // What it does (play or convert) and its hidden window
  let picked = null; // The file someone just picked, only while it is being read
  let isPicking = false;

  const hasOwn = () => !!settings.get('ownSound') && fs.existsSync(file);

  // Falls back to Windows' sound when the choice is unknown or its file is gone
  function get() {
    const id = OLD_NAMES[settings.get('sound')] || settings.get('sound');
    return id === 'none' || (id === 'own' && hasOwn()) || FUNNY.some(sound => sound.id === id) ? id : 'default';
  }

  function stop(kind) {
    for (const [name, win] of [...windows]) {
      if (kind && name !== kind) continue;
      windows.delete(name);
      if (!win.isDestroyed()) win.destroy();
    }
  }

  // Node's own texts name the path
  const hidePath = error => error.code ? new Error("CRMatcher couldn't read, save or remove this file.") : error;

  // Runs one of the functions in player.js in a new hidden window. A newer sound stops the one that plays.
  async function run(kind, code, seconds) {
    stop(kind);
    const win = new BrowserWindow({
      show: false, width: 200, height: 200, skipTaskbar: true, focusable: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    windows.set(kind, win);
    win.webContents.setAudioMuted(isMuted);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    let timer;
    try {
      return await Promise.race([
        win.loadURL(playerUrl).then(() => win.webContents.executeJavaScript(code)),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('The sound took too long.')), seconds * 1000);
          win.on('closed', () => resolve(null)); // A newer sound, or the app is closing
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
      if (windows.get(kind) === win) windows.delete(kind);
    }
  }

  // Gives its length and loudest point, or null when a newer sound stopped it
  const playFile = url => run('play', `play(${JSON.stringify(url)})`, MAX_SECONDS + 5);

  return {
    get,
    stop: () => stop(),
    describe: () => ({ chosen: get(), funny: FUNNY, own: hasOwn() ? settings.get('ownSound') : null }),
    choose(id) {
      if (!['default', 'none', ...(hasOwn() ? ['own'] : []), ...FUNNY.map(sound => sound.id)].includes(id)) throw new Error('Unknown choice.');
      settings.set({ sound: id });
    },
    // Plays the chosen sound, if the app has to
    async play() {
      const id = get();
      if (id === 'default' || id === 'none') return null;
      return playFile(id === 'own' ? '/own-sound' : `/sounds/${id}.wav`);
    },
    // Asks for a file and keeps its first seconds. The file itself is only read, and only here.
    async pick(win) {
      if (isPicking) return;
      isPicking = true;
      try {
        const source = await pickFile(win);
        if (!source) return;
        if (!TYPES.includes(path.extname(source).toLowerCase())) throw new Error(NOT_A_SOUND);
        const { size } = await fs.promises.stat(source);
        if (size > MAX_BYTES) throw new Error(`This file is too large. The limit is ${MAX_BYTES / 1e6} MB.`);
        picked = await fs.promises.readFile(source);
        const wav = await run('convert', `convert("/picked-sound", ${MAX_SECONDS})`, 20).catch(() => null);
        if (!wav) throw new Error(NOT_A_SOUND);
        fs.writeFileSync(`${file}.new`, Buffer.from(wav, 'base64'));
        fs.renameSync(`${file}.new`, file);
        settings.set({ sound: 'own', ownSound: clean(path.basename(source), 60) });
      } catch (error) {
        throw hidePath(error);
      } finally {
        picked = null;
        isPicking = false;
      }
    },
    remove() {
      stop();
      try { fs.rmSync(file, { force: true }); } catch (error) { throw hidePath(error); }
      settings.set({ ownSound: null, sound: settings.get('sound') === 'own' ? 'default' : settings.get('sound') });
    },
    // The two sounds that are not part of the app
    serve(pathname) {
      const bytes = pathname === '/picked-sound' ? picked : pathname === '/own-sound' && hasOwn() ? fs.readFileSync(file) : null;
      return bytes && new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' } });
    },
  };
}

module.exports = { FUNNY, PLAYER_POLICY, createSounds };
