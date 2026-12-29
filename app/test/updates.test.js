'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { startUpdates, toPlainText } = require('../src/updates');
const { createTokenStore } = require('../src/token-store');

test('an update is announced only after it was downloaded', () => {
  const updater = new EventEmitter();
  const quits = [];
  updater.checkForUpdates = async () => { throw new Error('offline'); };
  updater.quitAndInstall = (...values) => quits.push(values);
  const seen = [];
  const updates = startUpdates(updater, update => seen.push(update));
  assert.ok(updater.autoDownload && updater.autoInstallOnAppQuit && !updater.allowDowngrade);
  updater.emit('error', new Error('offline'));
  updates.restart();
  assert.deepEqual([quits, seen], [[], []]);
  updater.emit('update-downloaded', { version: '1.2.0', releaseNotes: 'Faster' });
  assert.deepEqual(seen, [{ version: '1.2.0', notes: 'Faster' }]);
  updates.restart();
  assert.deepEqual(quits, [[true, true]]);
});

test('looking for updates by hand gives an answer, and only then a failed download is reported', async () => {
  const updater = new EventEmitter();
  let answer, checks = 0, failed = 0;
  updater.checkForUpdates = () => { checks++; return answer(); };
  answer = async () => { throw new Error('offline'); };
  const updates = startUpdates(updater, () => {}, () => failed++);
  assert.deepEqual(await Promise.all([updates.checkNow(), updates.checkNow()]), ['failed', 'failed']);
  assert.equal(checks, 1); // The check at the start was still running, so all share it
  answer = async () => null;
  assert.equal(await updates.checkNow(), 'newest');
  answer = async () => ({ isUpdateAvailable: true, downloadPromise: Promise.reject(new Error('offline')) });
  assert.equal(await updates.checkNow(), 'downloading');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(failed, 1);
  updater.emit('update-downloaded', { version: '1.2.0' });
  assert.equal(await updates.checkNow(), 'ready');
  assert.equal(checks, 3);
});

test('release notes become plain text', () => {
  assert.equal(toPlainText('<h2>New</h2><ul><li>One</li><li>A &amp; B &lt;b&gt;</li></ul>'), 'New\n- One\n- A & B <b>');
  assert.equal(toPlainText(null), '');
});

test('the sign-in file is encrypted, or not written at all', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-')), 'sign-in.bin');
  const flip = data => Buffer.from(data).map(byte => byte ^ 90);
  const safe = { isEncryptionAvailable: () => true, encryptString: flip, decryptString: data => Buffer.from(flip(data)).toString() };
  const store = createTokenStore(file, safe);
  assert.equal(store.load(), null);
  assert.equal(store.save({ accessToken: 'ghu_1' }), true);
  assert.ok(!fs.readFileSync(file).includes('ghu_1'));
  assert.deepEqual(store.load(), { accessToken: 'ghu_1' });
  assert.equal(createTokenStore(file, { isEncryptionAvailable: () => false }).save({ accessToken: 'ghu_2' }), false);
  assert.ok(!fs.existsSync(file));
});
