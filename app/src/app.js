'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, powerMonitor, protocol, session } = require('electron');
const { createGitHub } = require('./github');
const { createTokenStore } = require('./token-store');
const { STEPS, createZoom } = require('./zoom');
const { startUpdates } = require('./updates');
const { createSettings } = require('./settings');
const { PLAYER_POLICY, createSounds } = require('./sounds');
const { createBackground } = require('./background');
const { createFollowing } = require('./following');
const { createMemory, createWatch } = require('./watch');
const { createLog } = require('./log');
const { toNotifications, toRefusal } = require('./news');
const { SURPRISE_POLICY, createSurprise } = require('./surprise');

const ORIGIN = 'app://crmatcher';
const UI = path.join(__dirname, 'ui');
const CODE_PAGE = 'https://github.com/login/device';
const WINDOWS_SETTINGS = 'ms-settings:notifications'; // learn.microsoft.com/windows/apps/develop/launch/launch-settings
const YOUTUBE_PAGES = ['https://www.youtube.com/t/terms', 'https://policies.google.com/privacy']; // YouTube asks apps with its player to link these

// The page itself is served as app://crmatcher/, so it has a real origin and a strict policy
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
  + "img-src https://avatars.githubusercontent.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Everything that touches the outside world comes in from main.js, so the tests can pass in fakes
function start({ version, appId, clientId, appSlug, fetch, openExternal, copyText, safeStorage, getUpdater, autostart, showNotification, clearNotifications = () => {}, pickSound, isMuted = false, surpriseTest = {}, args = [], updateDelay, teamEvery }) {
  // Two running copies would use up each other's refresh token
  if (!app.requestSingleInstanceLock()) return app.quit();

  app.setAppUserModelId(appId); // Windows shows notifications under this app's name

  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

  const configured = !!clientId && !clientId.includes('PUT_');
  // Without the app's public name, the general page still lets people change its projects
  const installUrl = /^[a-z0-9-]+$/i.test(appSlug) ? `https://github.com/apps/${appSlug}/installations/new` : 'https://github.com/settings/installations';
  let win = null;
  let github = null;
  let updates = null;
  let userCode = null;
  let zoom = null;
  let settings = null;
  let background = null;
  let watch = null;
  let log = null;
  let refusal = null; // Why Windows refused the last notification
  let following = null;
  let sounds = null;
  let surprise = null;
  let isHidden = false; // Started without showing the window

  const send = (name, value) => { if (win && !win.isDestroyed()) win.webContents.send(name, value); };

  function openLink(url) {
    let target;
    try { target = new URL(url); } catch { return; }
    if (YOUTUBE_PAGES.includes(url)) return openExternal(url);
    if (target.protocol === 'https:' && target.host === 'github.com' && !target.username) openExternal(target.href);
  }

  function setZoom(percent) {
    zoom.set(percent);
    win?.webContents.setZoomFactor(zoom.get() / 100);
    send('zoom', zoom.get());
  }

  // Ctrl with plus, minus, 0 or the mouse wheel uses the same steps as the buttons
  function watchZoomKeys(contents) {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
      const step = { '+': 1, '=': 1, '-': -1, '_': -1, '0': 0 }[input.key];
      if (step === undefined) return;
      event.preventDefault();
      setZoom(step ? zoom.next(step) : 100);
    });
    contents.on('zoom-changed', (event, direction) => setZoom(zoom.next(direction === 'in' ? 1 : -1)));
  }

  // ---------- Notifications ----------

  function updateWatch() {
    if (background.isOn() && github.isSignedIn()) watch.start();
    else watch.forget();
  }

  // Nothing is written once someone signed out, because that deletes the log
  const writeLog = text => { if (github.isSignedIn()) log.write(text); };

  // Several at once make one sound. Windows makes its own sound, the others come from the app.
  // Gives true or false for each one: did Windows take it?
  async function notify(items) {
    const isWindows = sounds.get() === 'default';
    const answers = await Promise.all(items.map((item, i) => showNotification({ ...item, silent: !isWindows || i > 0 })));
    const refusals = answers.map(text => typeof text === 'string' ? toRefusal(text) : null);
    const before = refusal;
    refusal = refusals.find(Boolean) || null;
    if (refusal !== before) {
      writeLog(`windows: ${refusal ? `refused a notification, ${refusal}` : 'takes notifications again'}`);
      sendCheck();
    }
    if (refusals.includes(null) && !isWindows) sounds.play().catch(error => console.error('Could not play the sound:', error.message));
    return refusals.map(text => text === null);
  }

  function showNews(news) {
    return notify(toNotifications(news).map(({ title, body, url }) => ({ title, body, onClick: () => url ? openLink(url) : background.show() })));
  }

  // For the line on the Notifications screen
  const getCheck = () => ({ ...watch.getStatus(), refusal });
  const sendCheck = () => send('check', getCheck());

  // Otherwise nobody would notice that the notifications stopped
  function saySignedOut() {
    if (!background.isOn()) return;
    notify([{ title: 'CRMatcher is signed out', body: 'Sign in again to keep getting notifications.', onClick: background.show }]);
  }

  const getNotificationState = () => ({ notifications: settings.get('notifications'), startWithWindows: settings.get('startWithWindows'), sound: sounds.describe(), check: getCheck() });

  function serve(request) {
    const url = new URL(request.url);
    const own = url.host === 'crmatcher' && sounds.serve(url.pathname);
    if (own) return own;
    const file = path.join(UI, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (url.host !== 'crmatcher' || !file.startsWith(UI + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href).then(answer => {
      const headers = new Headers(answer.headers);
      headers.set('Content-Security-Policy', { '/player.html': PLAYER_POLICY, '/surprise.html': SURPRISE_POLICY }[url.pathname] || POLICY);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(answer.body, { status: answer.status, headers });
    }, () => new Response('Not found', { status: 404 }));
  }

  // Answers one named call from the page. Errors go back as text, because Electron adds noise to thrown ones.
  function answer(name, handler) {
    ipcMain.handle(name, async (event, ...values) => {
      if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(`${ORIGIN}/`)) {
        return { error: 'Not allowed.' };
      }
      try {
        return { value: await handler(...values) };
      } catch (error) {
        return { error: error.message || 'Something went wrong.' };
      }
    });
  }

  function addCalls() {
    answer('get-state', () => ({
      configured,
      signedIn: github.isSignedIn(),
      installUrl,
      update: updates?.getReady() || null,
      version,
      canUpdate: !!updates,
      zoom: zoom.get(),
      zoomSteps: STEPS,
      ...getNotificationState(),
    }));
    answer('start-sign-in', async () => {
      if (!configured) throw new Error('CRMatcher is not registered on GitHub yet.');
      userCode = null;
      const started = await github.startSignIn();
      userCode = started.userCode;
      started.finished.then(
        result => { userCode = null; updateWatch(); send('signed-in', result); win?.show(); },
        error => { if (error.message !== 'cancelled') { userCode = null; send('sign-in-failed', error.message); } });
      return { userCode: started.userCode, expiresAt: started.expiresAt };
    });
    answer('cancel-sign-in', () => { userCode = null; github.cancelSignIn(); });
    answer('copy-code', () => {
      if (!userCode) throw new Error('There is no code to copy.');
      return copyText(userCode);
    });
    answer('open-code-page', () => openLink(CODE_PAGE));
    answer('sign-out', () => {
      github.signOut();
      watch.forget();
      following.forget();
      settings.set({ choices: null }); // Names of projects
      log.clear();
      clearNotifications();
    });
    answer('get-me', () => github.getMe());
    answer('get-projects', () => following.refresh());
    answer('get-following', () => following.list());
    answer('set-following', (name, key, on) => {
      const list = following.choose(name, key, on);
      watch.check();
      return list;
    });
    answer('get-pulls', project => github.getPulls(project));
    answer('get-reviews', (project, number) => github.getReviews(project, number));
    answer('take-review', async number => {
      const result = await github.takeReview(number);
      if (result.changed) watch.tookReview(result.project, number);
      return result;
    });
    answer('release-review', async number => {
      const result = await github.releaseReview(number);
      if (result.changed) watch.releasedReview(result.project, number);
      return result;
    });
    answer('get-team', project => github.getTeam(project));
    answer('get-people', () => github.getPeople());
    answer('save-team', (picks, replace) => github.saveTeam(picks, replace));
    const setSwitch = key => on => {
      if (typeof on !== 'boolean') throw new Error('Unknown choice.');
      background.change({ [key]: on });
      return getNotificationState();
    };
    answer('set-notifications', setSwitch('notifications'));
    answer('set-start-with-windows', setSwitch('startWithWindows'));
    answer('set-sound', id => { sounds.choose(id); return getNotificationState(); });
    answer('pick-sound', async () => { await sounds.pick(win); return getNotificationState(); });
    answer('remove-sound', () => { sounds.remove(); return getNotificationState(); });
    answer('play-sound', () => {
      if (sounds.get() !== 'default') return sounds.play();
      // Only Windows can play its own notification sound
      showNotification({ title: 'This is how CRMatcher sounds', body: '', silent: false, onClick: background.show });
    });
    // The same way as real news, with the chosen sound
    answer('test-notification', async () => {
      if (!background.isOn()) throw new Error('Turn on notifications first.');
      const [isTaken] = await notify([{ title: 'This is a test from CRMatcher', body: 'Real notifications look like this.', onClick: background.show }]);
      return { isTaken };
    });
    answer('open-windows-settings', () => openExternal(WINDOWS_SETTINGS));
    answer('try-me', async () => { await surprise.start(win); return getNotificationState(); });
    answer('set-zoom', percent => setZoom(percent));
    answer('check-for-updates', () => updates?.checkNow());
    answer('restart-to-update', () => updates?.restart());
  }

  function openWindow() {
    win = new BrowserWindow({
      width: 1180,
      height: 860,
      minWidth: 380,
      minHeight: 480,
      show: false,
      title: 'CRMatcher',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#181b1f' : '#ffffff',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        zoomFactor: zoom.get() / 100,
      },
    });
    win.webContents.on('dom-ready', () => win?.webContents.setZoomFactor(zoom.get() / 100));
    win.once('ready-to-show', () => { if (!isHidden) win.show(); });
    background.watchWindow(win);
    watchZoomKeys(win.webContents);
    win.on('closed', () => { win = null; sounds.stop(); surprise.close(); });
    win.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', event => { event.preventDefault(); openLink(event.url); });
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.loadURL(`${ORIGIN}/`);
    return win;
  }

  app.on('second-instance', (event, commandLine) => {
    if (!commandLine.includes('--hidden')) background?.show();
  });
  app.on('before-quit', () => { background?.quitting(); watch?.quitting(); });
  app.on('window-all-closed', () => app.quit());

  return app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', serve);
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    github = createGitHub({
      clientId,
      fetch,
      store: createTokenStore(path.join(app.getPath('userData'), 'sign-in.bin'), safeStorage),
      onSignedOut: message => {
        send('signed-out', message);
        watch.forget();
        following.forget();
        log.clear();
        if (!win?.isVisible()) saySignedOut();
      },
    });
    log = createLog(path.join(app.getPath('userData'), 'log.txt'));
    settings = createSettings(path.join(app.getPath('userData'), 'settings.json'));
    following = createFollowing({ github, settings });
    sounds = createSounds({ settings, file: path.join(app.getPath('userData'), 'my-sound.wav'), pickFile: pickSound, isMuted, playerUrl: `${ORIGIN}/player.html` });
    // In a session of its own, so it shares nothing with the app
    const apart = session.fromPartition('surprise');
    apart.protocol.handle('app', serve);
    surprise = createSurprise({ url: `${ORIGIN}/surprise.html`, session: apart, appId, isMuted, openExternal, log: writeLog, ...surpriseTest });
    background = createBackground({
      icon: path.join(__dirname, 'tray.ico'),
      settings,
      autostart,
      updateDelay,
      getWindow: () => win,
      getUpdates: () => updates,
      onChange: () => { updateWatch(); send('notifications', getNotificationState()); },
      onQuit: () => app.quit(),
    });
    watch = createWatch({
      github,
      memory: createMemory(path.join(app.getPath('userData'), 'news.json')),
      getFollowed: () => following.getFollowed(),
      notify: showNews,
      teamEvery,
      onStatus: sendCheck,
      log: writeLog,
      checkTeam: async () => {
        const news = await github.checkTeam();
        if (news) send('team', news);
      },
    });
    powerMonitor.on('resume', () => watch.check());
    zoom = createZoom(path.join(app.getPath('userData'), 'zoom.json'));
    session.defaultSession.clearCache(); // Older builds kept GitHub's raw answers here
    addCalls();
    isHidden = background.begin(args);
    openWindow();
    writeLog(`app: ${version} started, notifications: ${{ true: 'on', false: 'off' }[settings.get('notifications')] || 'not answered yet'}`);
    updateWatch();
    if (isHidden && !github.isSignedIn()) saySignedOut();
    const updater = getUpdater();
    if (updater) updates = startUpdates(updater, ready => {
      send('update-ready', ready);
      if (win && !win.isVisible()) background.updateWhileHidden();
    }, () => send('update-failed'));
    return win;
  });
}

module.exports = { start };
