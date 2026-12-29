'use strict';

const { app, clipboard, dialog, net, Notification, safeStorage, shell } = require('electron');
const { start } = require('./app');
const { createToasts } = require('./toasts');
const config = require('./config');
const { appId } = require('../package.json');

// The start with Windows. The installer removes the same entry when someone uninstalls the app.
const name = app.getName();
const autostart = {
  has: () => !app.isPackaged || app.getLoginItemSettings().launchItems.some(item => item.name === name),
  // Not compared with openAtLogin first: that looks under the app ID instead of this name
  set(on) {
    if (app.isPackaged) app.setLoginItemSettings({ name, path: process.execPath, args: ['--hidden'], openAtLogin: on });
  },
};

const { showNotification, clearNotifications } = createToasts(Notification);

start({
  version: app.getVersion(),
  appId,
  args: process.argv,
  autostart,
  showNotification,
  clearNotifications,
  pickSound: async win => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose a sound', properties: ['openFile'], filters: [{ name: 'Sounds', extensions: ['wav', 'mp3', 'ogg', 'm4a'] }],
    });
    return canceled ? null : filePaths[0];
  },
  clientId: config.GITHUB_CLIENT_ID,
  appSlug: config.GITHUB_APP_SLUG,
  // no-store: raw answers hold more than the app shows, so they must not land in the disk cache
  fetch: (url, options) => net.fetch(url, { ...options, cache: 'no-store', credentials: 'omit' }),
  openExternal: url => shell.openExternal(url),
  copyText: text => clipboard.writeText(text),
  safeStorage,
  // Only an installed app can update itself
  getUpdater: () => app.isPackaged ? require('electron-updater').autoUpdater : null,
});
