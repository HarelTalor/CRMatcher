'use strict';

// Opens the app again with the data window.js left, and checks that the zoom is right before the window shows.

const assert = require('node:assert/strict');
const { app, safeStorage } = require('electron');
const { start } = require('../src/app');

app.setPath('userData', process.env.CRM_TEST_DATA);
const refuse = async () => { throw new Error('No requests in this test'); };

async function main() {
  const win = await start({ version: '1.2.3', appId: 'io.github.hareltalor.crmatcher.check', autostart: { has: () => true, set() {} }, showNotification() {}, clientId: 'Iv1.test', appSlug: 'x', fetch: refuse, safeStorage, openExternal() {}, copyText() {}, getUpdater: () => null });
  await new Promise(resolve => win.once('show', resolve));
  assert.equal(Math.round(win.webContents.getZoomFactor() * 100), 125);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await win.webContents.executeJavaScript('document.getElementById("zoom-reset").textContent'), '125%');
  assert.equal(await win.webContents.executeJavaScript('document.getElementById("version-text").textContent'), 'Version 1.2.3');
  assert.ok(await win.webContents.executeJavaScript('document.getElementById("check-updates").hidden')); // Not installed, so it cannot update
  console.log('ok  the zoom is remembered and set before the window shows');
}

const limit = setTimeout(() => { console.error('Took too long'); app.exit(1); }, 20000);
main().then(() => 0, error => { console.error(error); return 1; }).then(code => { clearTimeout(limit); app.exit(code); });
