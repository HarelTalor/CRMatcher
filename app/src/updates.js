'use strict';

const CHECK_EVERY = 4 * 60 * 60 * 1000;

// Release notes arrive as text from latest.yml, or as HTML from the GitHub release page
function toPlainText(notes) {
  const text = Array.isArray(notes) ? notes.map(item => item.note || '').join('\n') : String(notes || '');
  return text
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>|<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 2000);
}

// updater: autoUpdater of electron-updater. onReady is called when an update is downloaded.
function startUpdates(updater, onReady) {
  let ready = null; // { version, notes }

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowDowngrade = false;
  updater.on('update-downloaded', info => {
    ready = { version: String(info.version), notes: toPlainText(info.releaseNotes) };
    onReady(ready);
  });
  // Being offline is normal. The next check tries again.
  updater.on('error', error => console.error('Update check failed:', error?.message));

  const check = () => Promise.resolve(updater.checkForUpdates()).catch(() => {});
  check();
  const timer = setInterval(check, CHECK_EVERY);
  timer.unref?.();

  return {
    getReady: () => ready,
    restart() {
      if (ready) updater.quitAndInstall(true, true); // Install quietly, then open the app again
    },
  };
}

module.exports = { startUpdates, toPlainText };
