'use strict';

const fs = require('node:fs');

const STEPS = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200]; // Percent

// Remembers the zoom in one small file, so it is known before the window opens
function createZoom(file) {
  let percent = 100;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (STEPS.includes(saved)) percent = saved;
  } catch {} // Never changed yet

  return {
    get: () => percent,
    // The step after (1) or before (-1) this one. Stays put at both ends.
    next: direction => STEPS[Math.min(Math.max(STEPS.indexOf(percent) + direction, 0), STEPS.length - 1)],
    set(value) {
      if (!STEPS.includes(value)) throw new Error('Unknown zoom.');
      percent = value;
      try { fs.writeFileSync(file, JSON.stringify(value)); } catch {} // Then it lasts until the app closes
    },
  };
}

module.exports = { STEPS, createZoom };
