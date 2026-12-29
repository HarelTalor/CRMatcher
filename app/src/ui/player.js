'use strict';

// Runs in the hidden window that sounds.js opens

const RATE = 44100;

async function decode(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('There is no sound.');
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await response.arrayBuffer());
  if (!sound.length) throw new Error('The sound is empty.');
  return sound;
}

const getPeak = sound => {
  let peak = 0;
  for (let c = 0; c < sound.numberOfChannels; c++) for (const value of sound.getChannelData(c)) peak = Math.max(peak, Math.abs(value));
  return peak;
};

async function play(url) {
  const sound = await decode(url);
  const context = new AudioContext();
  const source = new AudioBufferSourceNode(context, { buffer: sound });
  source.connect(context.destination);
  const ended = new Promise(resolve => { source.onended = resolve; });
  source.start();
  await ended;
  await new Promise(resolve => setTimeout(resolve, 200)); // What is still on its way to the speakers
  return { seconds: sound.duration, peak: getPeak(sound) };
}

// The first seconds as a small wav file, in base64, with a short fade when it was cut
async function convert(url, seconds) {
  const sound = await decode(url);
  const length = Math.min(sound.length, seconds * RATE);
  const fade = length < sound.length ? RATE / 5 : 0;
  const channels = Array.from({ length: Math.min(sound.numberOfChannels, 2) }, (_, c) => sound.getChannelData(c));
  const size = length * channels.length * 2;
  const view = new DataView(new ArrayBuffer(44 + size));
  const write = (at, text) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + size, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels.length, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * channels.length * 2, true);
  view.setUint16(32, channels.length * 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, size, true);
  let at = 44;
  for (let i = 0; i < length; i++) {
    const volume = fade ? Math.min(1, (length - i) / fade) : 1;
    for (const channel of channels) {
      view.setInt16(at, Math.max(-1, Math.min(1, channel[i])) * volume * 32767, true);
      at += 2;
    }
  }
  const bytes = new Uint8Array(view.buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
