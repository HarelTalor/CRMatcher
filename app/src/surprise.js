'use strict';

const { BrowserWindow, screen } = require('electron');

const VIDEO_ID = 'dQw4w9WgXcQ';
const VIDEO = `https://www.youtube.com/watch?v=${VIDEO_ID}`; // The official video, and the only address this window may open
// The page ends by itself: 6 seconds after the video starts, or 8 seconds after the press without it
const LONGEST = 15;
// Where YouTube's player gets its parts from. Everything else is refused.
const PLAYER_HOSTS = ['youtube.com', 'googlevideo.com', 'ytimg.com', 'ggpht.com', 'gstatic.com', 'googleapis.com', 'google.com', 'doubleclick.net'];
const SURPRISE_POLICY = "default-src 'none'; script-src 'self' https://www.youtube.com; style-src 'self'; font-src 'self'; media-src 'self'; "
  + "frame-src https://www.youtube.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Titles that src/ui/surprise.js sets before it closes the window
const PAGE_REASONS = ['click', 'time, with the video', 'time, without the video'];

const isPlayerHost = host => PLAYER_HOSTS.some(name => host === name || host.endsWith(`.${name}`));

function toVideo(target) {
  try {
    const { protocol, host, searchParams } = new URL(target);
    return protocol === 'https:' && host === 'www.youtube.com' && searchParams.get('v') === VIDEO_ID ? VIDEO : null;
  } catch { return null; }
}

// "Try me", after Play: "You just got rick rolled" at once, around the start of the real video in YouTube's own player.
// Only after a click, never for a real notification. The window has a session of its own that is emptied afterwards,
// no bridge to the app, and always closes from here. show and longest: stand-ins for the tests.
function createSurprise({ url, session, appId, isMuted, openExternal, log = () => {}, show = win => win.show(), longest = LONGEST }) {
  let running = null;
  let current = null;

  let reason = null; // Why it closed, for the log

  const close = why => {
    if (!current || current.isDestroyed()) return;
    reason ||= why;
    current.destroy();
  };

  session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.on('will-download', event => event.preventDefault());
  session.webRequest.onBeforeRequest(({ url: target }, callback) => {
    const { protocol, host } = new URL(target);
    callback({ cancel: !(['app:', 'blob:', 'data:'].includes(protocol) || (protocol === 'https:' && isPlayerHost(host))) });
  });
  // YouTube wants to know which app shows its player: https:// and the app's ID
  // (developers.google.com/youtube/terms/required-minimum-functionality)
  session.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube.com/*'] }, ({ requestHeaders }, callback) => {
    if (!Object.keys(requestHeaders).some(name => name.toLowerCase() === 'referer')) requestHeaders.Referer = `https://${appId}/`;
    callback({ requestHeaders });
  });

  // Gives a promise that ends when the window is gone
  function cover(parent) {
    return new Promise(resolve => {
      const opened = Date.now();
      reason = null;
      const { bounds } = screen.getDisplayMatching(parent.getBounds());
      const win = current = new BrowserWindow({
        ...bounds, show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, skipTaskbar: true, hasShadow: false, enableLargerThanScreen: true, title: 'CRMatcher',
        webPreferences: { session, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required' },
      });
      // Whatever happens in the page: closed after this time, also when it never gets ready
      const timer = setTimeout(() => close('too long'), longest * 1000);
      win.on('closed', () => {
        clearTimeout(timer);
        current = null;
        log(`try me: closed after ${((Date.now() - opened) / 1000).toFixed(1)} s, ${reason || 'by the page or Windows'}`);
        resolve();
      });
      // The page has no other way to say why it closes
      win.webContents.on('page-title-updated', (event, title) => { if (PAGE_REASONS.includes(title)) reason ||= title; });
      win.setBounds(bounds); // Windows shrinks a new window to the space above the taskbar
      win.setAlwaysOnTop(true, 'screen-saver');
      win.webContents.setAudioMuted(isMuted);
      win.webContents.on('render-process-gone', () => close('crashed'));
      win.webContents.on('unresponsive', () => close('not responding'));
      win.webContents.on('will-navigate', event => event.preventDefault());
      win.webContents.on('before-input-event', (event, input) => { if (input.type === 'keyDown' && input.key === 'Escape') close('Esc'); });
      // The button, and the links to the same video in YouTube's player
      win.webContents.setWindowOpenHandler(({ url: target }) => {
        const video = toVideo(target);
        if (video) {
          openExternal(video);
          setImmediate(() => close('opened the video'));
        }
        return { action: 'deny' };
      });
      let isReady = false;
      win.once('ready-to-show', () => {
        isReady = true;
        if (!win.isDestroyed()) show(win);
      });
      // Once the text is there, a part of the video that fails to load does not end it
      win.loadURL(url).catch(error => {
        if (isReady) log(`try me: a part did not load, ${error.errno ?? 'unknown'}`);
        else close('did not load');
      });
    });
  }

  async function start(parent) {
    if (parent.isDestroyed() || !parent.isVisible()) return;
    try {
      await cover(parent);
    } finally {
      session.clearStorageData().then(() => session.clearCache()).catch(() => {});
      if (!parent.isDestroyed() && parent.isVisible()) parent.focus();
    }
  }

  return {
    close: () => close('the app closed it'),
    // A second click while it runs does not start another one
    start: parent => running ||= start(parent).finally(() => { running = null; }),
  };
}

module.exports = { SURPRISE_POLICY, VIDEO, createSurprise };
