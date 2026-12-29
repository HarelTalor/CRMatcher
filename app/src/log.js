'use strict';

const fs = require('node:fs');

const MAX_LINES = 300;

// A small file with what went wrong, to look at when someone says "it does not work". It stays on this computer and is
// deleted on sign-out. Callers write fixed words, numbers and error codes only: never a name, a title or a token.
function createLog(file, { now = Date.now, max = MAX_LINES } = {}) {
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-max); } catch {} // Nothing written yet
  return {
    write(text) {
      lines = [...lines, `${new Date(now()).toISOString()} ${String(text).replace(/\s+/g, ' ').slice(0, 200)}`].slice(-max);
      try { fs.writeFileSync(file, `${lines.join('\n')}\n`); } catch {} // A log must never stop the app
    },
    clear() {
      lines = [];
      try { fs.rmSync(file, { force: true }); } catch {}
    },
  };
}

module.exports = { createLog };
