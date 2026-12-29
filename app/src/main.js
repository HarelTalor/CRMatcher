'use strict';

const { app, clipboard, net, safeStorage, shell } = require('electron');
const { start } = require('./app');
const config = require('./config');

start({
  version: app.getVersion(),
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
