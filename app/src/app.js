'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, protocol, session } = require('electron');
const { createGitHub } = require('./github');
const { createTokenStore } = require('./token-store');
const { STEPS, createZoom } = require('./zoom');
const { startUpdates } = require('./updates');

const ORIGIN = 'app://crmatcher';
const UI = path.join(__dirname, 'ui');
const CODE_PAGE = 'https://github.com/login/device';

// The page itself is served as app://crmatcher/, so it has a real origin and a strict policy
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
  + "img-src https://avatars.githubusercontent.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Everything that touches the outside world comes in from main.js, so the tests can pass in fakes
function start({ version, clientId, appSlug, fetch, openExternal, copyText, safeStorage, getUpdater }) {
  // Two running copies would use up each other's refresh token
  if (!app.requestSingleInstanceLock()) return app.quit();

  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

  const configured = !!clientId && !clientId.includes('PUT_');
  // Without the app's public name, the general page still lets people change its projects
  const installUrl = /^[a-z0-9-]+$/i.test(appSlug) ? `https://github.com/apps/${appSlug}/installations/new` : 'https://github.com/settings/installations';
  let win = null;
  let github = null;
  let updates = null;
  let userCode = null;
  let zoom = null;

  const send = (name, value) => { if (win && !win.isDestroyed()) win.webContents.send(name, value); };

  function openLink(url) {
    let target;
    try { target = new URL(url); } catch { return; }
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

  function serve(request) {
    const url = new URL(request.url);
    const file = path.join(UI, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (url.host !== 'crmatcher' || !file.startsWith(UI + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href).then(answer => {
      const headers = new Headers(answer.headers);
      headers.set('Content-Security-Policy', POLICY);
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
    }));
    answer('start-sign-in', async () => {
      if (!configured) throw new Error('CRMatcher is not registered on GitHub yet.');
      userCode = null;
      const started = await github.startSignIn();
      userCode = started.userCode;
      started.finished.then(
        result => { userCode = null; send('signed-in', result); win?.show(); },
        error => { if (error.message !== 'cancelled') { userCode = null; send('sign-in-failed', error.message); } });
      return { userCode: started.userCode, expiresAt: started.expiresAt };
    });
    answer('cancel-sign-in', () => { userCode = null; github.cancelSignIn(); });
    answer('copy-code', () => {
      if (!userCode) throw new Error('There is no code to copy.');
      return copyText(userCode);
    });
    answer('open-code-page', () => openLink(CODE_PAGE));
    answer('sign-out', () => github.signOut());
    answer('get-me', () => github.getMe());
    answer('get-projects', () => github.getProjects());
    answer('get-pulls', project => github.getPulls(project));
    answer('get-reviews', (project, number) => github.getReviews(project, number));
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
    win.once('ready-to-show', () => win.show());
    watchZoomKeys(win.webContents);
    win.on('closed', () => { win = null; });
    win.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', event => { event.preventDefault(); openLink(event.url); });
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.loadURL(`${ORIGIN}/`);
    return win;
  }

  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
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
      onSignedOut: message => send('signed-out', message),
    });
    zoom = createZoom(path.join(app.getPath('userData'), 'zoom.json'));
    session.defaultSession.clearCache(); // Older builds kept GitHub's raw answers here
    addCalls();
    openWindow();
    const updater = getUpdater();
    if (updater) updates = startUpdates(updater, ready => send('update-ready', ready), () => send('update-failed'));
    return win;
  });
}

module.exports = { start };
