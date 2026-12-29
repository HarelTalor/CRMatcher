'use strict';

const WAIT_FOR_VIDEO = 5000; // Offline, refused or an ad that takes too long: then without the video
const WITH_VIDEO = 6000;     // From the moment the video plays
const WITHOUT_VIDEO = 8000;  // From the beginning

// Drawn by hand in a field of 100 by 100: notes, a horn, a star, confetti and a squiggle
const SHAPES = [
  'M27 78 V18 L88 6 V68 H78 V28 L37 36 V78 Z M38 80 a15 12 0 1 1 -30 0 a15 12 0 1 1 30 0 Z M89 70 a15 12 0 1 1 -30 0 a15 12 0 1 1 30 0 Z',
  'M46 78 V8 H56 Q60 28 84 40 Q88 54 78 64 Q78 46 56 38 V78 Z M57 80 a18 13 0 1 1 -36 0 a18 13 0 1 1 36 0 Z',
  'M6 42 L34 40 L90 14 V86 L34 60 L6 58 Z M34 40 V60 M42 63 L48 84 H60 L55 68',
  'M50 6 L62 37 L95 39 L69 60 L78 93 L50 74 L22 93 L31 60 L5 39 L38 37 Z',
  'M22 34 L70 18 L80 64 L32 82 Z',
  'M50 14 L90 82 L10 80 Z',
  'M8 60 Q20 20 34 50 T60 50 T92 38',
];
const COLOURS = ['#1a4fd0', '#cfe0ff', '#c9f2b8', '#fff0a3', '#e6d4ff', '#ffd0c2', '#b3261e'];
const COUNT = 44;
const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pick = (from, to) => from + Math.random() * (to - from);
const make = (name, attributes) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
};

// The title tells src/surprise.js why, for the log
function leave(reason) {
  document.title = reason;
  close();
}

document.addEventListener('click', event => { if (!event.target.closest('#video')) leave('click'); });

function drawShapes() {
  for (let i = 0; i < COUNT; i++) {
    const size = `${pick(7, 17)}vmin`;
    const shape = make('svg', { class: 'shape', viewBox: '0 0 100 100', 'aria-hidden': 'true' });
    const isLine = i % SHAPES.length === 6;
    shape.append(make('path', { d: SHAPES[i % SHAPES.length], fill: isLine ? 'none' : COLOURS[i % 5 + (i % 3)], ...(isLine ? { 'stroke-width': 17 } : {}) }));
    if (isLine) shape.append(make('path', { class: 'line', d: SHAPES[6], fill: 'none', stroke: COLOURS[1 + Math.floor(i / 7) % 5], 'stroke-width': 8 }));
    shape.style.width = shape.style.height = size;
    const at = (x, y, turn) => `translate(${x}vw, ${y}vh) translate(-50%, -50%) rotate(${turn}deg)`;
    document.body.append(shape);
    if (isCalm) {
      shape.style.transform = at(pick(4, 96), i % 2 ? pick(3, 18) : pick(82, 97), pick(-30, 30));
      continue;
    }
    // Around the screen, or straight across it
    const [start, radius, from, to, turn] = [pick(0, 2 * Math.PI), pick(36, 50), pick(0, 100), pick(0, 100), pick(-360, 360)];
    const path = i % 2
      ? Array.from({ length: 25 }, (_, k) => at(50 + radius * Math.cos(start + k * Math.PI / 12), 50 + radius * Math.sin(start + k * Math.PI / 12), 20 * Math.sin(k * Math.PI / 4)))
      : i % 4 ? [at(-15, from, 0), at(115, to, turn)] : [at(from, 115, 0), at(to, -15, turn)];
    shape.animate(path.map(transform => ({ transform })), { duration: pick(3000, 5500), delay: -pick(0, 3000), iterations: Infinity });
  }
}

// The text, the shapes and the horn come at once. The video needs a moment to load.
const started = performance.now();
let isPlaying = false;
let end = null;
const endAfter = wait => { clearTimeout(end); end = setTimeout(() => leave(isPlaying ? 'time, with the video' : 'time, without the video'), wait); };

drawShapes();
new Audio('sounds/dj-air-horn.wav').play().catch(() => {});

function goOnWithoutVideo() {
  if (isPlaying) return;
  clearTimeout(giveUp);
  document.body.classList.add('alone');
  document.getElementById('player')?.remove(); // Also stops it
  endAfter(WITHOUT_VIDEO - (performance.now() - started));
}
const giveUp = setTimeout(goOnWithoutVideo, WAIT_FOR_VIDEO);

// YouTube's own player, from the first second (developers.google.com/youtube/iframe_api_reference)
window.onYouTubeIframeAPIReady = () => {
  if (!document.getElementById('player')) return;
  new YT.Player('player', {
    videoId: 'dQw4w9WgXcQ',
    playerVars: { autoplay: 1, start: 0, playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onError: ({ data }) => { console.warn(`YouTube's player says ${data}`); goOnWithoutVideo(); },
      onStateChange: ({ data }) => {
        if (data !== YT.PlayerState.PLAYING || isPlaying || !document.getElementById('player')) return;
        isPlaying = true;
        clearTimeout(giveUp);
        endAfter(WITH_VIDEO);
      },
    },
  });
};
const api = document.createElement('script');
api.src = 'https://www.youtube.com/iframe_api';
api.onerror = goOnWithoutVideo;
document.head.append(api);
