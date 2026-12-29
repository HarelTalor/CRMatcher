'use strict';

const NO_ANSWER = 5000; // After this Windows probably has it. Better missing than shown twice.
const GRACE = 1500;     // Electron says "show" as soon as it handed the notification over. A refusal by Windows can come after that.

// The notifications of Windows. Notification: Electron's class.
function createToasts(Notification, { noAnswer = NO_ANSWER, grace = GRACE } = {}) {
  const shown = new Set(); // Keeps notifications alive, so a click on one still works
  return {
    // Gives null when Windows took it, or Electron's text about why not
    showNotification({ title, body, silent, onClick }) {
      if (!Notification.isSupported()) return 'not supported';
      const item = new Notification({ title, body, silent });
      shown.add(item);
      if (shown.size > 50) shown.delete(shown.values().next().value);
      item.on('click', () => { shown.delete(item); onClick(); });
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), noAnswer);
        item.on('show', () => setTimeout(() => { clearTimeout(timer); resolve(null); }, grace));
        item.on('failed', (event, error) => { clearTimeout(timer); shown.delete(item); resolve(String(error)); });
        item.show();
      });
    },
    // Titles should not stay in Windows after signing out
    clearNotifications() {
      for (const item of shown) item.close();
      shown.clear();
    },
  };
}

module.exports = { createToasts };
