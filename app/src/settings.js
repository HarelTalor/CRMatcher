'use strict';

const fs = require('node:fs');

// notifications: null until someone answered the question. choices: see following.js. sound and ownSound: see sounds.js.
const DEFAULTS = { notifications: null, startWithWindows: true, triedUpdate: null, comeBackHidden: false, choices: null, sound: 'default', ownSound: null };

// What someone chose about notifications, in one small file
function createSettings(file) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {} // Nothing chosen yet
  const values = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (key in saved) values[key] = saved[key];

  return {
    get: key => values[key],
    set(changes) {
      Object.assign(values, changes);
      try { fs.writeFileSync(file, JSON.stringify(values)); } catch {} // Then it lasts until the app closes
    },
  };
}

module.exports = { createSettings };
