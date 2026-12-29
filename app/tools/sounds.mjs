// Makes the funny notification sounds in src/ui/sounds, except dj-air-horn.wav (see README.md).
// Everything is calculated here: no recordings, no known songs.
// Run in app/ after a change: node tools/sounds.mjs

import fs from 'node:fs';

const RATE = 22050;
const LOUDEST = 10 ** (-22 / 20);  // Loudest 0.4 seconds. Windows' own notification sound has -21 dB.
const PEAK = 10 ** (-12 / 20);     // Highest point, also like Windows' own sound
const TAU = 2 * Math.PI;

let seed = 1; // The same noise every time, so the files only change when this script does
const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;

const make = (seconds, play) => Float64Array.from({ length: Math.round(seconds * RATE) }, (_, i) => play(i / RATE));
const saw = phase => 2 * (phase - Math.floor(phase + 0.5));
const clamp = value => Math.min(1, Math.max(0, value));
const envelope = (t, length, attack = 0.02, release = 0.06) => clamp(t / attack) * clamp((length - t) / release);
const mix = (sound, part, start) => part.forEach((value, i) => { const at = i + Math.round(start * RATE); if (at < sound.length) sound[at] += value; });

// Band-pass filter. frequency can be a number or change over time.
function band(input, frequency, q) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return input.map((x, i) => {
    const w = TAU * Math.min(typeof frequency === 'number' ? frequency : frequency(i / RATE), RATE * 0.45) / RATE;
    const alpha = Math.sin(w) / (2 * q);
    const y = (alpha * (x - x2) + 2 * Math.cos(w) * y1 - (1 - alpha) * y2) / (1 + alpha);
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  });
}
const add = (...parts) => parts[0].map((_, i) => parts.reduce((sum, part) => sum + part[i], 0));
const scale = (part, factor) => part.map(value => value * factor);

// One tone whose pitch follows pitch(t)
function tone(seconds, pitch, wave = saw) {
  let phase = 0;
  return make(seconds, t => wave(phase += pitch(t) / RATE));
}

const SOUNDS = {
  'stadium-horn'() {
    const sound = make(1.7, () => 0);
    for (const [start, length] of [[0, 0.14], [0.2, 0.14], [0.4, 0.14], [0.6, 1.05]]) {
      const parts = [466, 470, 587, 703].map(pitch => tone(length, t => pitch * (1 - 0.06 * Math.exp(-t * 30))));
      mix(sound, add(...parts).map((value, i) => Math.tanh(value) * envelope(i / RATE, length, 0.01, 0.05)), start);
    }
    return sound;
  },
  'dun-dun-duuun'() {
    const sound = make(2, () => 0);
    for (const [start, length, pitches] of [[0, 0.26, [110, 165, 220]], [0.34, 0.26, [110, 165, 220]], [0.7, 1.3, [78, 110, 156, 185, 311]]]) {
      const parts = pitches.flatMap(pitch => [0.996, 1.004].map(off => tone(length, () => pitch * off)));
      const raw = add(...parts);
      const part = add(band(raw, 500, 0.6), make(length, t => 3 * Math.sin(TAU * 55 * t) * Math.exp(-t * 9)));
      mix(sound, part.map((value, i) => value * envelope(i / RATE, length, 0.012, length > 1 ? 0.7 : 0.08)), start);
    }
    return sound;
  },
};

export function measure(sound, rate = RATE) {
  const size = Math.round(rate * 0.4);
  let loudest = 0;
  for (let i = 0; i < sound.length; i += size >> 2) {
    let energy = 0;
    for (let j = i; j < Math.min(sound.length, i + size); j++) energy += sound[j] ** 2;
    loudest = Math.max(loudest, Math.sqrt(energy / size));
  }
  return { loudest, peak: sound.reduce((most, value) => Math.max(most, Math.abs(value)), 0) };
}

// The same loudness for all. High points are rounded off instead of cut.
function level(sound) {
  // Without the part nobody hears, and without a click at the start
  let x = 0, y = 0;
  let result = sound.map((value, i) => { y = 0.985 * (y + value - x); x = value; return y * clamp(i / RATE / 0.003) * clamp((sound.length - i) / RATE / 0.01); });
  for (let i = 0; i < 12; i++) {
    const factor = LOUDEST / measure(result).loudest;
    result = result.map(value => PEAK * Math.tanh(value * factor / PEAK));
  }
  return result;
}

function toWav(sound) {
  const file = Buffer.alloc(44 + sound.length * 2);
  file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
  file.writeUInt32LE(RATE, 24); file.writeUInt32LE(RATE * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34);
  file.write('data', 36); file.writeUInt32LE(sound.length * 2, 40);
  sound.forEach((value, i) => file.writeInt16LE(Math.round(value * 32767), 44 + i * 2));
  return file;
}

const folder = new URL('../src/ui/sounds/', import.meta.url);
fs.mkdirSync(folder, { recursive: true });
for (const [name, create] of Object.entries(SOUNDS)) {
  seed = 1;
  const file = toWav(level(create()));
  fs.writeFileSync(new URL(`${name}.wav`, folder), file);
  console.log(`${name}.wav  ${((file.length - 44) / 2 / RATE).toFixed(2)} s  ${Math.round(file.length / 1000)} kB`);
}
