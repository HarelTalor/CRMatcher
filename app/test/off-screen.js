'use strict';

// Loaded before every test that opens the app (see tools/work.mjs). Someone may be working on this computer, so the
// windows go outside every screen, never take the focus and have no button in the taskbar.

const { app, screen, BrowserWindow } = require('electron');

const { showInactive } = BrowserWindow.prototype;
BrowserWindow.prototype.show = function show() { showInactive.call(this); };
BrowserWindow.prototype.focus = () => {};
app.focus = () => {};
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // Or Chromium stops drawing windows nobody sees

app.on('browser-window-created', (event, win) => {
  win.setFocusable(false);
  win.setSkipTaskbar(true);
  const away = () => {
    if (win.isDestroyed()) return;
    const right = Math.max(...screen.getAllDisplays().map(({ bounds }) => bounds.x + bounds.width));
    if (win.getPosition()[0] < right + 500) win.setPosition(right + 1000, 100);
  };
  away();
  win.on('move', away);
});
