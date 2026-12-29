'use strict';

const CHECK_EVERY = 30 * 60 * 1000;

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
// onFailed is called when a download fails that started after someone asked for a check.
function startUpdates(updater, onReady, onFailed = () => {}) {
  let ready = null; // { version, notes }
  let checking = null;
  let asked = false; // Someone clicked the button. Other failures stay quiet.

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowDowngrade = false;
  updater.on('update-downloaded', info => {
    asked = false;
    ready = { version: String(info.version), notes: toPlainText(info.releaseNotes) };
    onReady(ready);
  });
  // Being offline is normal. The next check tries again.
  updater.on('error', error => console.error('Update check failed:', error?.message));

  // Answers 'newest', 'downloading', 'ready' or 'failed'. Calls during a check share its answer.
  function check() {
    if (ready) return Promise.resolve('ready');
    checking ||= (async () => {
      try {
        const found = await updater.checkForUpdates();
        if (!found?.isUpdateAvailable) return 'newest';
        found.downloadPromise?.catch(() => {
          if (asked) onFailed();
          asked = false;
        });
        return ready ? 'ready' : 'downloading';
      } catch {
        return 'failed';
      }
    })().finally(() => { checking = null; });
    return checking;
  }
  check();
  const timer = setInterval(check, CHECK_EVERY);
  timer.unref?.();

  return {
    getReady: () => ready,
    async checkNow() {
      asked = true;
      const answer = await check();
      if (answer !== 'downloading') asked = false;
      return answer;
    },
    restart() {
      if (ready) updater.quitAndInstall(true, true); // Install quietly, then open the app again
    },
  };
}

module.exports = { startUpdates, toPlainText };
