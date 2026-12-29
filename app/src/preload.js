'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function call(name, ...values) {
  const { value, error } = await ipcRenderer.invoke(name, ...values);
  if (error) throw new Error(error);
  return value;
}

const listen = (name, callback) => { ipcRenderer.on(name, (event, value) => callback(value)); };

// Everything the page can ask for. Tokens are never part of an answer.
contextBridge.exposeInMainWorld('crmatcher', {
  getState: () => call('get-state'),
  startSignIn: () => call('start-sign-in'),
  cancelSignIn: () => call('cancel-sign-in'),
  copyCode: () => call('copy-code'),
  openCodePage: () => call('open-code-page'),
  signOut: () => call('sign-out'),
  getMe: () => call('get-me'),
  getProjects: () => call('get-projects'),
  getPulls: project => call('get-pulls', project),
  getReviews: (project, number) => call('get-reviews', project, number),
  setZoom: percent => call('set-zoom', percent),
  checkForUpdates: () => call('check-for-updates'),
  restartToUpdate: () => call('restart-to-update'),
  onSignedIn: callback => listen('signed-in', callback),
  onSignInFailed: callback => listen('sign-in-failed', callback),
  onSignedOut: callback => listen('signed-out', callback),
  onZoom: callback => listen('zoom', callback),
  onUpdateReady: callback => listen('update-ready', callback),
  onUpdateFailed: callback => listen('update-failed', callback),
});
