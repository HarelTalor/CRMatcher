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
  takeReview: number => call('take-review', number),
  releaseReview: number => call('release-review', number),
  getTeam: project => call('get-team', project),
  getPeople: () => call('get-people'),
  saveTeam: (picks, replace) => call('save-team', picks, replace),
  getFollowing: () => call('get-following'),
  setFollowing: (name, key, on) => call('set-following', name, key, on),
  setNotifications: on => call('set-notifications', on),
  setSound: id => call('set-sound', id),
  pickSound: () => call('pick-sound'),
  removeSound: () => call('remove-sound'),
  playSound: () => call('play-sound'),
  testNotification: () => call('test-notification'),
  openWindowsSettings: () => call('open-windows-settings'),
  tryMe: () => call('try-me'),
  setStartWithWindows: on => call('set-start-with-windows', on),
  setZoom: percent => call('set-zoom', percent),
  checkForUpdates: () => call('check-for-updates'),
  restartToUpdate: () => call('restart-to-update'),
  onSignedIn: callback => listen('signed-in', callback),
  onSignInFailed: callback => listen('sign-in-failed', callback),
  onSignedOut: callback => listen('signed-out', callback),
  onNotifications: callback => listen('notifications', callback),
  onCheck: callback => listen('check', callback),
  onTeam: callback => listen('team', callback),
  onZoom: callback => listen('zoom', callback),
  onUpdateReady: callback => listen('update-ready', callback),
  onUpdateFailed: callback => listen('update-failed', callback),
});
