'use strict';

const { Menu, Tray } = require('electron');

const HIDDEN_UPDATE_AFTER = 60 * 1000; // Time to open the window again before a waiting update is installed

// Keeps the app near the clock when its window is closed, but only while notifications are on.
// autostart: { has(), set(on) } looks for, adds or removes the start with Windows.
function createBackground({ icon, settings, autostart, getWindow, getUpdates, onChange, onQuit, updateDelay = HIDDEN_UPDATE_AFTER }) {
  let tray = null;
  let quitting = false;
  let timer = null;

  const isOn = () => settings.get('notifications') === true;

  function show() {
    clearTimeout(timer);
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function drawTray() {
    if (!isOn()) {
      tray?.destroy();
      tray = null;
      return;
    }
    if (!tray) {
      tray = new Tray(icon);
      tray.setToolTip('CRMatcher');
      tray.on('click', show);
    }
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open CRMatcher', click: show },
      { label: 'Notifications', type: 'checkbox', checked: true, click: () => { change({ notifications: false }); show(); } },
      { type: 'separator' },
      { label: 'Quit', click: onQuit },
    ]));
  }

  // Changes notifications or the start with Windows. Without notifications there is no start with Windows.
  function change(changes) {
    settings.set(changes);
    autostart.set(isOn() && settings.get('startWithWindows') === true);
    drawTray();
    onChange();
  }

  // People who never quit still get updates: install quietly while nobody is looking, and come back hidden.
  // Each version is tried once, so an installer that fails does not start over and over.
  function updateWhileHidden() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const ready = getUpdates()?.getReady();
      const win = getWindow();
      if (!ready || !isOn() || !win || win.isVisible() || settings.get('triedUpdate') === ready.version) return;
      settings.set({ triedUpdate: ready.version, comeBackHidden: true });
      getUpdates().restart();
    }, updateDelay);
  }

  return {
    isOn,
    show,
    change,
    updateWhileHidden,
    // At the start: should the window stay hidden?
    begin(args) {
      const back = args.includes('--updated') && settings.get('comeBackHidden');
      if (settings.get('comeBackHidden')) settings.set({ comeBackHidden: false });
      drawTray();
      // Installed again after uninstalling: the choice is still there, but the start with Windows is not
      if (isOn() && settings.get('startWithWindows') && !autostart.has()) autostart.set(true);
      return isOn() && (args.includes('--hidden') || back);
    },
    watchWindow(win) {
      win.on('close', event => {
        if (quitting || !isOn()) return;
        event.preventDefault();
        win.hide();
        updateWhileHidden();
      });
    },
    quitting() { quitting = true; },
  };
}

module.exports = { createBackground };
