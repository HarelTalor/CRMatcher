'use strict';

// Everything from GitHub comes through window.crmatcher (see ../preload.js).

const github = window.crmatcher;

// ---------- Light and dark mode ----------

// Follows the computer until someone picks the other mode with the button
const THEME_KEY = 'crmatcher_theme_v1';        // 'light' or 'dark', missing while following the computer
const systemDark = matchMedia('(prefers-color-scheme: dark)');

function readTheme() {
  const theme = localStorage.getItem(THEME_KEY);
  return theme === 'light' || theme === 'dark' ? theme : null;
}

const isDark = () => readTheme() ? readTheme() === 'dark' : systemDark.matches;

function applyTheme() {
  const theme = readTheme();
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  for (const button of document.querySelectorAll('.theme-button')) {
    button.textContent = isDark() ? 'Light mode' : 'Dark mode';
  }
}

function switchTheme() {
  const dark = !isDark();
  // Back to what the computer uses: forget the choice and follow the computer again
  if (dark === systemDark.matches) localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  applyTheme();
}

applyTheme();
systemDark.addEventListener('change', applyTheme);
for (const button of document.querySelectorAll('.theme-button')) button.addEventListener('click', switchTheme);

// ---------- Saved data ----------

const PROJECT_KEY = 'crmatcher_project_v1';    // "owner/repo"
const CLAIMS_KEY = 'crmatcher_claims_v1';      // { "login owner/repo#12": 0 or 1 }

function readJSON(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

const claimKey = pull => `${me.login} ${project}#${pull.number}`.toLowerCase();
const getClaim = pull => (readJSON(CLAIMS_KEY) || {})[claimKey(pull)];

function setClaim(pull, slot) {
  const claims = readJSON(CLAIMS_KEY) || {};
  if (slot === null) delete claims[claimKey(pull)];
  else claims[claimKey(pull)] = slot;
  localStorage.setItem(CLAIMS_KEY, JSON.stringify(claims));
}

// ---------- State ----------

let me = null;         // { login, name, avatar }
let project = null;    // "owner/repo"
let pulls = [];        // { number, title, url, author, draft, createdAt, requested, reviews }
let checkedAt = null;
let loading = false;
let run = 0;           // Goes up with every load, so late answers to an older one are ignored
let visit = 0;         // Goes up with every sign-in and sign-out, for the same reason

async function load() {
  const current = ++run;
  const from = project;
  const known = new Map(pulls.map(pull => [pull.number, pull]));
  loading = true;
  showNotice('');
  renderStatus();
  try {
    const list = await github.getPulls(from);
    if (current !== run) return;

    // A Map drops the duplicates that appear when a pull request opens between two pages
    pulls = [...new Map(list.map(item => [item.number, {
      ...item,
      url: `https://github.com/${from}/pull/${Number(item.number)}`,
      requested: item.requested.filter(isPerson),
      reviews: known.get(item.number)?.reviews || null,
    }])).values()];
    render();

    // Reviews need one request per pull request: run six at a time and fill the rows in as they arrive
    const waiting = [...pulls];
    const worker = async () => {
      while (waiting.length && current === run) {
        const pull = waiting.shift();
        try {
          pull.reviews = await github.getReviews(from, pull.number);
        } catch (error) {
          waiting.length = 0;
          throw error;
        }
        if (current === run) renderRow(pull);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    if (current === run) checkedAt = new Date();
  } catch (error) {
    if (current === run) showNotice(error.message);
  } finally {
    if (current === run) {
      loading = false;
      render();
    }
  }
}

// ---------- Who is in which box ----------

const isPerson = user => user && user.type !== 'Bot';

// Everyone reviewing on GitHub, in order: people who already reviewed, then people who were asked
function getReviewers(pull) {
  const people = new Map();
  for (const review of pull.reviews || []) {
    const login = review.user?.login || 'ghost';
    if (login === pull.author || (review.user && !isPerson(review.user))) continue;
    const person = people.get(login) || { login, avatar: review.user?.avatar_url, state: null };
    // Like GitHub, a later comment does not replace an approval or a request for changes
    const decisive = ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state);
    if (decisive || !person.state) person.state = review.state;
    people.set(login, person);
  }
  for (const user of pull.requested) {
    const person = people.get(user.login) || { login: user.login, avatar: user.avatar_url };
    person.state = 'REQUESTED'; // Also covers being asked again after a review
    people.set(user.login, person);
  }
  return [...people.values()];
}

// Returns the two boxes (a person or null) and the reviewers that did not fit
function getSlots(pull) {
  const people = getReviewers(pull);
  const slots = [null, null];
  const claim = getClaim(pull);
  if (claim !== undefined && people.length < 2 && !people.some(person => person.login === me.login)) {
    slots[claim] = { login: me.login, avatar: me.avatar, state: 'CLAIMED' };
  }
  for (let i = 0; i < 2; i++) {
    if (!slots[i]) slots[i] = people.shift() || null;
  }
  return { slots, others: people };
}

// ---------- Drawing ----------

const $ = id => document.getElementById(id);

// Builds elements with textContent only. Titles and names are written by other people.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'onclick') node.addEventListener('click', value);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(name, value);
  }
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
}

function setAvatar(img, url) {
  const safe = String(url || '').startsWith('https://avatars.githubusercontent.com/');
  img.hidden = !safe;
  if (safe) img.src = url;
  return img;
}

function ago(date) {
  const minutes = Math.round((Date.now() - new Date(date)) / 60000);
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (minutes < 60) return format.format(-Math.max(minutes, 0), 'minute');
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), 'hour');
  return format.format(-Math.round(minutes / 60 / 24), 'day');
}

const STATES = {
  APPROVED: { text: 'Approved', look: 'approved' },
  CHANGES_REQUESTED: { text: 'Asked for changes', look: 'changes' },
  COMMENTED: { text: 'Waiting for fixes', look: 'fixes' },
  DISMISSED: { text: 'Review dismissed' },
  PENDING: { text: 'Started a review' },
  REQUESTED: { text: 'Waiting for review', look: 'waiting' },
  CLAIMED: { text: 'Taken by you' },
};
const MY_STATES = ['PENDING', 'CLAIMED', 'DISMISSED']; // Blue when it is you
const COMPACT_ABOVE = 12; // With more pull requests than this, the rows get lower

function getLook(person) {
  if (!person) return 'free';
  if (person.login === me.login && MY_STATES.includes(person.state)) return 'mine';
  return STATES[person.state]?.look || '';
}

function drawSlot(pull, slots, index, others) {
  const person = slots[index];
  const shape = `box ${index === 0 ? 'first' : 'second'}`;
  const which = el('span', { class: 'which' }, index === 0 ? 'First reviewer' : 'Second reviewer');

  if (!pull.reviews) {
    return el('div', { class: `${shape} free` }, which, loading ? 'Loading' : 'Not loaded');
  }
  if (!person) {
    const canTake = pull.author !== me.login && !slots.some(other => other?.login === me.login);
    if (!canTake) return el('div', { class: `${shape} free` }, which, 'No one yet');
    return el('button', {
      class: `${shape} free`,
      type: 'button',
      'data-focus': `${pull.number}-${index}`,
      'aria-label': `Take ${index === 0 ? 'first' : 'second'} review of ${pull.title}`,
      onclick: () => { setClaim(pull, index); renderRow(pull, index); renderStatus(); },
    }, which, 'Take review');
  }

  const isMe = person.login === me.login;
  const name = isMe ? me.name : person.login;
  const state = el('div', { class: 'state' }, STATES[person.state]?.text || 'Reviewing');
  if (person.state === 'CLAIMED') {
    state.append(' ', el('button', {
      class: 'text-button',
      type: 'button',
      'data-focus': `${pull.number}-${index}`,
      'aria-label': `Release review of ${pull.title}`,
      onclick: () => { setClaim(pull, null); renderRow(pull); renderStatus(); },
    }, 'Release'));
  }
  if (index === 1 && others.length) {
    state.append(el('span', { title: others.map(other => other.login).join(', ') }, `, and ${others.length} more`));
  }
  return el('div', { class: `${shape} ${getLook(person)}` },
    which,
    el('div', { class: 'person' },
      setAvatar(el('img', { class: 'avatar', alt: '' }), person.avatar),
      el('div', {}, el('div', { class: 'name', dir: 'auto', title: name }, name), state)));
}

function drawRow(pull, justTaken) {
  const { slots, others } = getSlots(pull);
  const drawLine = index => el('div', {
    class: `line ${pull.reviews ? getLook(slots[index]) : 'free'} ${justTaken === index ? 'drawn' : ''}`,
  });
  return el('li', { class: 'chain', id: `pull-${pull.number}` },
    el('div', { class: 'box pull' },
      el('a', { class: 'title', dir: 'auto', href: pull.url, target: '_blank', rel: 'noopener noreferrer', title: pull.title }, pull.title),
      el('div', { class: 'meta' }, `${pull.draft ? 'Draft ' : ''}#${pull.number} by `,
        setAvatar(el('img', { class: 'face', alt: '' }), pull.authorAvatar),
        `${pull.author === me.login ? 'you' : pull.author}, ${ago(pull.createdAt)}`)),
    drawLine(0),
    drawSlot(pull, slots, 0, others),
    drawLine(1),
    drawSlot(pull, slots, 1, others));
}

// Redrawing replaces the button that was just pressed, so put the keyboard focus back
function keepFocus(redraw) {
  const key = document.activeElement?.dataset?.focus;
  redraw();
  if (key) document.querySelector(`[data-focus="${key}"]`)?.focus();
}

function renderRow(pull, justTaken) {
  keepFocus(() => $(`pull-${pull.number}`)?.replaceWith(drawRow(pull, justTaken)));
}

function renderStatus() {
  const free = pulls.filter(pull => pull.reviews && getSlots(pull).slots.includes(null)).length;
  const count = pulls.length === 1 ? '1 open pull request' : `${pulls.length} open pull requests`;
  const allLoaded = pulls.every(pull => pull.reviews);
  const spots = !pulls.length || !allLoaded ? '' : free ? `, ${free} with a free spot` : ', no free spots';
  $('summary').textContent = checkedAt || pulls.length ? count + spots : '';
  $('checked').textContent = loading ? '' : checkedAt
    ? `Checked at ${checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
  $('refresh').textContent = loading ? 'Checking GitHub' : 'Refresh';
  $('refresh').disabled = loading;
  $('status').hidden = $('refresh').hidden = !project;
}

function render() {
  $('my-name').textContent = me.name;
  setAvatar($('my-avatar'), me.avatar);
  $('project-link').textContent = project || 'Choose a project';
  if (project) $('project-link').href = `https://github.com/${project}`;
  else $('project-link').removeAttribute('href');

  $('rows').classList.toggle('compact', pulls.length > COMPACT_ABOVE);
  keepFocus(() => $('rows').replaceChildren(...pulls.map(pull => drawRow(pull))));
  $('headings').hidden = $('note').hidden = pulls.length === 0;
  $('empty').hidden = pulls.length > 0 || !checkedAt || loading;
  $('empty').textContent = `${project} has no open pull requests.`;
  renderStatus();
}

function showNotice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

// ---------- Screens ----------

function showConnectNotice(message) {
  $('connect-notice').textContent = message;
  $('connect-notice').hidden = !message;
}

function forget() {
  run++;
  visit++;
  me = project = checkedAt = null;
  pulls = [];
  loading = false;
}

function openConnect(message = '') {
  forget();
  $('rows').replaceChildren();
  $('projects').replaceChildren();
  $('board-screen').hidden = true;
  $('connect-screen').hidden = false;
  $('code-panel').hidden = true;
  $('start-panel').hidden = false;
  $('sign-in').disabled = false;
  showConnectNotice(message);
}

async function openSignedIn() {
  forget();
  const current = visit;
  $('connect-screen').hidden = true;
  $('board-screen').hidden = false;
  $('picker').hidden = $('board').hidden = true;
  $('my-name').textContent = '';
  setAvatar($('my-avatar'), null);
  try {
    const user = await github.getMe();
    if (current !== visit) return;
    me = user;
  } catch (error) {
    if (current !== visit) return;
    // Offline at start: stay signed in and offer to try again
    $('board').hidden = false;
    $('project-link').textContent = 'CRMatcher';
    $('project-link').removeAttribute('href');
    $('change-project').hidden = true;
    $('refresh').hidden = false;
    $('refresh').disabled = false;
    $('refresh').textContent = 'Try again';
    $('summary').textContent = $('checked').textContent = '';
    $('headings').hidden = $('note').hidden = $('empty').hidden = true;
    showNotice(error.message);
    return;
  }
  $('my-name').textContent = me.name;
  setAvatar($('my-avatar'), me.avatar);
  const saved = readJSON(PROJECT_KEY);
  if (typeof saved === 'string' && saved) openBoard(saved);
  else openPicker();
}

function openBoard(name) {
  if (name !== project) {
    project = name;
    localStorage.setItem(PROJECT_KEY, JSON.stringify(name));
    pulls = [];
    checkedAt = null;
  }
  $('picker').hidden = true;
  $('board').hidden = false;
  $('change-project').hidden = false;
  render();
  load();
}

async function openPicker() {
  const current = visit;
  $('board').hidden = true;
  $('picker').hidden = false;
  $('picker-cancel').hidden = !project;
  $('picker-error').textContent = '';
  $('no-projects').hidden = true;
  $('picker-reload').disabled = true;
  $('picker-reload').textContent = 'Checking GitHub';
  try {
    const names = await github.getProjects();
    if (current !== visit) return;
    $('projects').replaceChildren(...names.map(name => el('li', {},
      el('button', { type: 'button', 'aria-current': name === project ? 'true' : null, onclick: () => openBoard(name) }, name))));
    $('no-projects').hidden = names.length > 0;
  } catch (error) {
    if (current === visit) $('picker-error').textContent = error.message;
  } finally {
    $('picker-reload').disabled = false;
    $('picker-reload').textContent = 'Check again';
  }
}

function showUpdate(update) {
  $('update-title').textContent = `Version ${update.version} is ready`;
  $('update-notes').textContent = update.notes;
  $('update').hidden = false;
  if ($('update-status').textContent) showUpdateStatus('ready');
}

const UPDATE_STATUS = {
  checking: 'Checking…',
  newest: 'You have the newest version.',
  downloading: 'Downloading the new version…',
  ready: 'The new version is ready.',
  failed: "Couldn't check for updates. Try again later.",
  'download-failed': "Couldn't download the new version. Try again later.",
};

// Only shown after someone clicked the button. Checks that run by themselves stay quiet.
function showUpdateStatus(status) {
  $('update-status').textContent = UPDATE_STATUS[status];
  $('check-updates').disabled = status === 'checking' || status === 'downloading';
}

$('check-updates').addEventListener('click', async () => {
  showUpdateStatus('checking');
  const answer = await github.checkForUpdates().catch(() => 'failed');
  if ($('update-status').textContent === UPDATE_STATUS.checking) showUpdateStatus(answer);
});

// Shows the real zoom, which only main.js changes
let zoom = 100;
let zoomSteps = [100];

function showZoom(percent) {
  zoom = percent;
  $('zoom-reset').textContent = `${percent}%`;
  $('zoom-reset').setAttribute('aria-label', `Zoom is ${percent}%. Reset zoom to 100%`);
  $('zoom-out').disabled = percent === zoomSteps[0];
  $('zoom-in').disabled = percent === zoomSteps.at(-1);
}

// ---------- Actions ----------

$('zoom-out').addEventListener('click', () => github.setZoom(zoomSteps[zoomSteps.indexOf(zoom) - 1]));
$('zoom-in').addEventListener('click', () => github.setZoom(zoomSteps[zoomSteps.indexOf(zoom) + 1]));
$('zoom-reset').addEventListener('click', () => github.setZoom(100));

$('sign-in').addEventListener('click', async () => {
  $('sign-in').disabled = true;
  showConnectNotice('');
  try {
    const { userCode } = await github.startSignIn();
    $('code').textContent = userCode;
    $('code').setAttribute('aria-label', `Copy code ${userCode}`);
    $('code-status').textContent = 'Waiting for you to approve on GitHub.';
    $('start-panel').hidden = true;
    $('code-panel').hidden = false;
    $('copy-open').focus();
  } catch (error) {
    showConnectNotice(error.message);
  } finally {
    $('sign-in').disabled = false;
  }
});

// A small message at the bottom that goes away by itself
let toastTimer = null;

function startToastTimer() {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('shown'), 2500);
}

// Normally at the bottom. In a very small window that may be taken: then in the free spot nearest to it.
function placeToast(toast) {
  const fits = () => {
    const box = toast.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight
      && [...document.querySelectorAll('#code, #code-panel .actions > *, .zoom, .version')].every(item => {
        const other = item.getBoundingClientRect();
        return box.top >= other.bottom || box.bottom <= other.top || box.left >= other.right || box.right <= other.left;
      });
  };
  const findSpot = () => {
    toast.style.bottom = '';
    if (fits()) return true;
    for (let bottom = 4; bottom < innerHeight; bottom += 4) {
      toast.style.bottom = `${bottom}px`;
      if (fits()) return true;
    }
    return false;
  };
  if (findSpot()) return;
  scrollTo(0, document.body.scrollHeight); // The end of the page has room for it
  findSpot();
}

function showToast(message, failed = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('shown');
  toast.classList.toggle('failed', failed);
  placeToast(toast);
  startToastTimer();
}

// Wait while the person is in the browser, so the message is still there when they come back
window.addEventListener('blur', () => clearTimeout(toastTimer));
window.addEventListener('focus', startToastTimer);

async function copyCode() {
  try {
    await github.copyCode();
    showToast('Copied code');
  } catch {
    getSelection().selectAllChildren($('code'));
    showToast("Couldn't copy. Select the code and press Ctrl+C.", true);
  }
}

$('code').addEventListener('click', copyCode);

$('copy').addEventListener('click', copyCode);
$('copy-open').addEventListener('click', async () => {
  await copyCode();
  await github.openCodePage();
});
$('cancel').addEventListener('click', () => {
  github.cancelSignIn();
  openConnect();
});

$('sign-out').addEventListener('click', async () => {
  await github.signOut();
  localStorage.removeItem(PROJECT_KEY);
  openConnect();
});

$('refresh').addEventListener('click', () => { if (me) load(); else openSignedIn(); });
$('change-project').addEventListener('click', openPicker);
$('picker-reload').addEventListener('click', openPicker);
$('picker-cancel').addEventListener('click', () => {
  $('picker').hidden = true;
  $('board').hidden = false;
});
$('update-restart').addEventListener('click', () => {
  $('update-restart').disabled = true;
  github.restartToUpdate();
});

github.onSignedIn(({ saved }) => {
  openSignedIn();
  $('unsaved').hidden = saved;
});
github.onSignInFailed(message => openConnect(message));
github.onSignedOut(message => openConnect(message));
github.onUpdateReady(showUpdate);
github.onUpdateFailed(() => showUpdateStatus('download-failed'));
github.onZoom(showZoom);

// Coming back from GitHub: look for new projects, or look again if the last check is over a minute old
window.addEventListener('focus', () => {
  if (!me) return;
  if (!$('picker').hidden) {
    if (!$('picker-reload').disabled) openPicker();
  } else if (project && !loading && checkedAt && Date.now() - checkedAt > 60000) {
    load();
  }
});

github.getState().then(state => {
  $('version-text').textContent = `Version ${state.version}`;
  $('check-updates').hidden = !state.canUpdate;
  zoomSteps = state.zoomSteps;
  showZoom(state.zoom);
  $('install-link').href = state.installUrl;
  if (state.update) showUpdate(state.update);
  if (state.signedIn) return openSignedIn();
  openConnect(state.configured ? ''
    : 'CRMatcher is not registered on GitHub yet, so nobody can sign in. The steps are in app/README.md.');
  $('sign-in').disabled = !state.configured;
});
