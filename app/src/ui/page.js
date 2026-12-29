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
const TAKEN_KEY = 'crmatcher_taken_v1';        // Reviews taken here: { "login owner/repo#12": true }

// Until 1.0.2 "Take review" was only a private note. Those notes are never sent to GitHub.
localStorage.removeItem('crmatcher_claims_v1');

function readJSON(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

const keyOf = pull => `${me.login} ${project}#${pull.number}`.toLowerCase();
const isTaken = pull => (readJSON(TAKEN_KEY) || {})[keyOf(pull)] === true;

function setTaken(key, taken) {
  const all = readJSON(TAKEN_KEY) || {};
  if (taken) all[key] = true;
  else delete all[key];
  localStorage.setItem(TAKEN_KEY, JSON.stringify(all));
}

// Forget reviews of this project that are no longer waiting for this person
function tidyTaken() {
  const waiting = new Set(pulls.filter(pull => pull.requested.some(user => user.login === me.login)).map(keyOf));
  const start = `${me.login} ${project}#`.toLowerCase();
  for (const key of Object.keys(readJSON(TAKEN_KEY) || {})) {
    if (key.startsWith(start) && !waiting.has(key) && !changing.has(key)) setTaken(key, false);
  }
}

// ---------- State ----------

let me = null;         // { login, name, avatar }
let project = null;    // "owner/repo"
let pulls = [];        // { number, title, url, author, draft, createdAt, requested, reviews }
let checkedAt = null;
let loading = false;
let run = 0;           // Goes up with every load, so late answers to an older one are ignored
let following = [];    // { name, role, ticked, everything } of every project
let team = null;       // { status, levels, admin } of the project, null until it is known
let teamNews = 0;      // Goes up with every newer answer about it, so a slow load does not bring back an old one
let notifications = null; // null until someone answered the question
let visit = 0;         // Goes up with every sign-in and sign-out, for the same reason
const changing = new Set();  // Pull requests that are being changed on GitHub, by keyOf()
const messages = new Map();  // What went wrong with a change, by keyOf()

async function load(keepMessages = false) {
  const current = ++run;
  const from = project;
  const known = new Map(pulls.map(pull => [pull.number, pull]));
  loading = true;
  if (!keepMessages) messages.clear();
  showNotice('');
  renderStatus();
  try {
    // Without an answer about the levels, the ones shown before stay and the pull requests still show
    let problem = '';
    const news = teamNews;
    const [list, answer] = await Promise.all([github.getPulls(from),
      github.getTeam(from).catch(error => { problem = error.message; return team; })]);
    if (current !== run) return;
    if (news === teamNews) team = answer;

    // A Map drops the duplicates that appear when a pull request opens between two pages
    pulls = [...new Map(list.map(item => [item.number, {
      ...item,
      url: `https://github.com/${from}/pull/${Number(item.number)}`,
      reviews: known.get(item.number)?.reviews || null,
    }])).values()];
    tidyTaken();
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
    if (current === run) {
      checkedAt = new Date();
      if (problem) showNotice(problem);
    }
  } catch (error) {
    if (current === run) showNotice(error.message);
  } finally {
    if (current === run) {
      loading = false;
      render();
    }
  }
}

// ---------- Who is in which box (see reviewers.js) ----------

const getBoxes = pull => getSlots(pull, team?.levels || null);

function setTeam(value) {
  if (!value) return;
  teamNews++;
  if (JSON.stringify(value) === JSON.stringify(team)) return;
  team = value;
  render();
}

// Adds or removes this person as a reviewer on GitHub, then draws what GitHub says
async function changeReview(pull, take) {
  const key = keyOf(pull);
  if (changing.has(key)) return;
  const current = visit;
  const from = project;
  changing.add(key);
  messages.delete(key);
  renderRow(pull);
  let result;
  try {
    result = await (take ? github.takeReview(pull.number) : github.releaseReview(pull.number));
  } catch (error) {
    result = { pull: null, changed: false, message: error.message };
  }
  changing.delete(key);
  if (current !== visit) return;
  if (result.changed) setTaken(key, take);
  if (from !== project) return;
  const shown = pulls.find(item => item.number === pull.number);
  if (!shown) return;
  if (result.pull) {
    const { requested, reviews, closed } = result.pull;
    Object.assign(shown, { requested, reviews, closed });
  }
  if (result.message) messages.set(key, result.message);
  setTeam(result.team);
  renderRow(shown, take && result.changed ? getBoxes(shown).slots.findIndex(person => person?.login === me.login) : undefined);
  renderStatus();
  if (loading) load(true); // That check may have started before the change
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
};
const MY_STATES = ['PENDING', 'DISMISSED']; // Blue when it is you
const COMPACT_ABOVE = 12; // With more pull requests than this, the rows get lower

function getLook(person) {
  if (!person) return 'free';
  if (person.login === me.login && MY_STATES.includes(person.state)) return 'mine';
  return STATES[person.state]?.look || '';
}

// The box where this person can take the review, or -1
function getMyPlace(pull) {
  if (!pull.reviews || pull.closed || pull.author === me.login || getReviewers(pull).some(person => person.login === me.login)) return -1;
  return getPlace(pull, team?.levels || null, me.login);
}

function drawTakeButton(pull, look, ...before) {
  const busy = changing.has(keyOf(pull));
  return el('button', {
    class: look,
    type: 'button',
    'data-focus': pull.number,
    'aria-disabled': busy ? 'true' : null, // Not "disabled", which would lose the keyboard focus
    'aria-label': `${busy ? 'Adding you to' : 'Take'} review of ${pull.title}`,
    onclick: () => changeReview(pull, true),
  }, ...before, busy ? 'Adding you…' : 'Take review');
}

function drawSlot(pull, slots, index, others) {
  const person = slots[index];
  const busy = changing.has(keyOf(pull));
  const shape = `box ${index === 0 ? 'first' : 'second'}`;
  const which = el('span', { class: 'which' }, index === 0 ? 'First reviewer' : 'Second reviewer');

  if (!pull.reviews) {
    return el('div', { class: `${shape} free` }, which, loading ? 'Loading' : 'Not loaded');
  }
  if (!person) {
    if (index === getMyPlace(pull)) return drawTakeButton(pull, `${shape} free`, which);
    return el('div', { class: `${shape} free` }, which, index === 1 && team?.levels ? 'Needs a senior' : 'No one yet');
  }

  const isMe = person.login === me.login;
  const name = isMe ? me.name : person.login;
  const state = el('div', { class: 'state' }, STATES[person.state]?.text || 'Reviewing');
  if (isMe && person.state === 'REQUESTED' && isTaken(pull)) {
    state.append(' ', el('button', {
      class: 'text-button',
      type: 'button',
      'data-focus': pull.number,
      'aria-disabled': busy ? 'true' : null,
      'aria-label': `Release review of ${pull.title}`,
      onclick: () => changeReview(pull, false),
    }, busy ? 'Releasing…' : 'Release'));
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
  const { slots, others, needsSenior } = getBoxes(pull);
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
    drawSlot(pull, slots, 1, others),
    // Two juniors fill both boxes, so a senior takes the review here
    pull.reviews && needsSenior ? el('div', { class: 'row-need' }, el('span', {}, 'A senior is still needed.'),
      getMyPlace(pull) === 1 ? drawTakeButton(pull, 'text-button') : null) : null,
    messages.has(keyOf(pull)) ? el('p', { class: 'row-message', role: 'alert' }, messages.get(keyOf(pull))) : null);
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
  const free = pulls.filter(pull => pull.reviews && (getBoxes(pull).slots.includes(null) || getBoxes(pull).needsSenior)).length;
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
  showRole();
  if (project) $('project-link').href = `https://github.com/${project}`;
  else $('project-link').removeAttribute('href');

  $('rows').classList.toggle('compact', pulls.length > COMPACT_ABOVE);
  keepFocus(() => $('rows').replaceChildren(...pulls.map(pull => drawRow(pull))));
  $('headings').hidden = $('note').hidden = pulls.length === 0;
  $('note-levels').hidden = !team?.levels;
  showTeamHint();
  $('empty').hidden = pulls.length > 0 || !checkedAt || loading;
  $('empty').textContent = `${project} has no open pull requests.`;
  renderStatus();
}

// ---------- Notifications ----------

const ROLES = { admin: 'Team leader', write: 'Developer', read: 'Developer' };

function showRole() {
  const role = following.find(item => item.name === project)?.role;
  $('my-role').hidden = !role;
  $('my-role').textContent = ROLES[role] || '';
}

function drawFollowing() {
  showRole();
  const draw = (list, error) => $(list).replaceChildren(...following.map(({ name, role, ticked, everything }) => {
    const box = (key, on, text, ...more) => {
      const input = el('input', { type: 'checkbox', 'data-focus': `${list} ${key} ${name}` });
      input.checked = on;
      input.addEventListener('change', async () => {
        $(error).textContent = '';
        try {
          following = await github.setFollowing(name, key, input.checked);
        } catch (problem) {
          $(error).textContent = problem.message;
        }
        keepFocus(drawFollowing);
      });
      return el('label', {}, input, el('span', { dir: 'auto' }, text), ...more);
    };
    return el('li', {},
      box('ticked', ticked, name, el('span', { class: 'role' }, role === 'read' ? 'Can only read' : ROLES[role])),
      role === 'admin' && ticked ? box('everything', everything, 'Everything: also all reviews, and what is merged or closed') : null);
  }));
  draw('ask-projects', 'ask-error');
  draw('settings-projects', 'settings-error');
  $('ask-what').textContent = 'In the ticked projects, you hear about new pull requests, review requests, and your own pull requests: who takes or releases the review, and what they say.'
    + (following.some(item => item.role === 'admin') ? ' Where you are a team leader, you hear about everything.' : '');
}

function showNotifications(state) {
  notifications = state.notifications;
  $('set-notifications').checked = notifications === true;
  $('set-start').checked = notifications === true && state.startWithWindows;
  $('set-start').disabled = notifications !== true;
  showSound(state.sound);
  showCheck(state.check);
  showAsk();
}

const toClock = time => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

// "Last check 17:20, working", or what is wrong
function showCheck({ at, problem, until, projects, refusal }) {
  $('check').hidden = notifications !== true;
  const last = at ? `Last check ${toClock(at)}` : 'No check has worked yet';
  const text = {
    offline: `${last}. Now GitHub can't be reached. Check the internet connection.`,
    low: `${last}. GitHub's hourly limit is almost used up, so the next check is at ${toClock(until)}.`,
    wait: `${last}. GitHub asked to wait, so the next check is at ${toClock(until)}.`,
    refused: `${last}. GitHub doesn't let CRMatcher read ${projects?.join(', ')}. Is the CRMatcher app still installed there?`,
    'no-project': 'No project is ticked below, so you get no notifications.',
    github: `${last}. GitHub has a problem now. CRMatcher keeps trying.`,
    unknown: `${last}. The last try did not work. CRMatcher keeps trying.`,
  }[problem] || (at ? `${last}, working.` : 'Checking GitHub for the first time…');
  const windows = refusal === 'off' ? 'Notifications from CRMatcher are turned off in Windows. '
    : refusal ? `Windows refused the last notification (${refusal}). ` : '';
  $('check-status').textContent = windows + text;
  $('check-status').className = windows || problem ? 'error' : 'quiet';
  if (refusal === 'off') $('windows-settings').hidden = false;
}

let soundState = null;
let isTryMe = false; // Picked in the list, but never saved: it only starts with Play

// The list: Windows' own sound, none, the funny ones, Try me, and the person's own
function showSound(sound) {
  soundState = sound;
  const { chosen, funny, own } = sound;
  const option = ({ id, name }) => el('option', { value: id }, name);
  $('set-sound').replaceChildren(option({ id: 'default', name: 'Windows default' }), option({ id: 'none', name: 'No sound' }),
    ...funny.map(option), option({ id: 'try-me', name: 'Try me' }), ...(own ? [option({ id: 'own', name: own })] : []));
  $('set-sound').value = isTryMe ? 'try-me' : chosen;
  $('set-sound').disabled = $('pick-sound').disabled = notifications !== true;
  $('play-sound').disabled = notifications !== true || (chosen === 'none' && !isTryMe);
  $('remove-sound').hidden = !own;
}

const useSound = action => async () => {
  $('sound-error').textContent = '';
  try {
    const state = await action();
    isTryMe = false; // Not earlier: a second click on Play must not play the saved sound
    if (state?.sound) showNotifications(state);
  } catch (error) {
    isTryMe = false;
    try { showNotifications(await github.getState()); } catch {} // The list shows what is really chosen
    $('sound-error').textContent = error.message;
  }
};

// Asked once, after signing in. The list of projects has to be there first.
function showAsk() {
  $('ask').hidden = !(me && notifications === null && following.length && $('settings').hidden && $('team').hidden);
}

async function loadFollowing() {
  const current = visit;
  try {
    const list = await github.getFollowing();
    if (current !== visit) return;
    following = list;
    keepFocus(drawFollowing);
    showAsk();
  } catch (error) {
    if (current === visit) $('settings-error').textContent = error.message;
  }
}

// ---------- Screens and tabs ----------

const TABS = { 'open-projects': ['picker', 'board'], 'open-settings': ['settings'], 'open-team': ['team'] };

// Shows one screen (or none, with null) and marks its tab
function showScreen(name) {
  if (isTryMe) { // Not kept
    isTryMe = false;
    showSound(soundState);
  }
  for (const [tab, screens] of Object.entries(TABS)) {
    for (const id of screens) $(id).hidden = id !== name;
    if (screens.includes(name)) $(tab).setAttribute('aria-current', 'page');
    else $(tab).removeAttribute('aria-current');
  }
  for (const id of ['settings-back', 'team-back']) {
    $(id).hidden = !project;
    $(id).title = `Back to ${project}`;
    $(id).setAttribute('aria-label', $(id).title);
  }
}

function openSettings() {
  showScreen('settings');
  $('settings-error').textContent = $('sound-error').textContent = $('test-result').textContent = '';
  $('windows-settings').hidden = true;
  showAsk();
  $('set-notifications').focus();
  loadFollowing();
}

function closeSettings() {
  if (project) showScreen('board');
  else openPicker();
  showAsk();
  $('open-settings').focus();
}

const choose = (action, box) => async () => {
  try {
    showNotifications(await action(box.checked));
  } catch (error) {
    box.checked = !box.checked;
    $('settings-error').textContent = error.message;
  }
};

// ---------- Team: who is junior and who is senior ----------

const TEAM_PATH = 'crmatcher-database/team.json';
let people = null;         // { project, status, problem, people: [{ login, avatar, role, level, unsaved }] }
let picks = new Map();     // What was picked and not saved yet: username -> level
const otherPicks = new Map(); // The same for the projects that are not open: project -> picks
let teamRun = 0;           // Goes up with every look at the people, so late answers are ignored
let savingTeam = false;
let saveProblem = '';      // Why the last save failed. Stays until the next save or choice.
let toGitHub = false;      // Went to GitHub to add or remove people

const TEAM_HINTS = {
  none: 'Choose who is junior and who is senior. The second review is then only for seniors.',
  unreadable: `CRMatcher can't read ${TEAM_PATH}, so junior and senior levels are off.`,
  blocked: "GitHub doesn't let CRMatcher read the junior and senior levels of this project yet.",
};

// For team leaders only: the button at the top, and a hint while there are no levels
function showTeamHint() {
  const hint = team?.admin ? TEAM_HINTS[team.status] : '';
  $('open-team').hidden = !(project && team?.admin);
  $('open-team').textContent = picks.size ? 'Team (not saved)' : 'Team';
  $('hint').hidden = !hint;
  $('hint-text').textContent = hint || '';
}

function forgetTeam() {
  teamRun++;
  team = people = null;
  toGitHub = false;
  saveProblem = '';
  picks = new Map();
  $('people').replaceChildren();
  $('team-problem').hidden = $('team-replace').hidden = true;
  $('team-error').textContent = '';
}

function drawPeople() {
  // What GitHub already says is not a change any more, and someone who left the project can't be shown or saved
  for (const [login, level] of people ? picks : []) {
    const person = people.people.find(item => item.login === login);
    if (!person || person.level === level || person.role === 'admin') picks.delete(login);
  }
  const problem = people?.problem || (people?.status === 'unreadable' ? TEAM_HINTS.unreadable : '');
  $('team-problem').hidden = !problem;
  $('team-problem').textContent = problem;
  keepFocus(() => $('people').replaceChildren(...(people?.people || []).map(({ login, avatar, role, level, unsaved }) => {
    const mark = el('span', { class: 'changed' }, 'Not saved');
    mark.hidden = !picks.has(login) && !unsaved;
    const choice = (value, text) => {
      const input = el('input', { type: 'radio', name: `level ${login}`, 'data-focus': `level ${value} ${login}` });
      input.checked = (picks.get(login) || level) === value;
      input.addEventListener('change', () => {
        if (value === level) picks.delete(login);
        else picks.set(login, value);
        mark.hidden = !picks.has(login);
        $('team-error').textContent = saveProblem = '';
        $('team-replace').hidden = true;
        showTeamStatus();
      });
      return el('label', {}, input, text);
    };
    return el('li', {},
      setAvatar(el('img', { class: 'avatar', alt: '' }), avatar),
      el('span', { class: 'who', dir: 'auto' }, login),
      el('span', { class: 'role' }, role === 'read' ? 'Can only read' : ROLES[role]),
      mark,
      role === 'admin' ? el('span', { class: 'levels quiet' }, 'Always senior')
        : el('div', { class: 'levels', role: 'radiogroup', 'aria-label': `Level of ${login}` }, choice('junior', 'Junior'), choice('senior', 'Senior')));
  })));
  showTeamStatus();
}

function showTeamStatus(message = '') {
  const count = picks.size === 1 ? '1 change is not saved yet.' : `${picks.size} changes are not saved yet.`;
  $('team-status').textContent = message || (picks.size ? count : people?.status === 'none' ? 'Nothing is saved yet.'
    : people?.people.some(person => person.unsaved) ? 'Not every team leader is saved as senior yet. Click Save, so the others see it too.' : '');
  $('team-save').hidden = !people;
  $('team-save').textContent = savingTeam ? 'Saving…' : 'Save';
  $('team-save').setAttribute('aria-disabled', savingTeam);
  for (const input of $('people').querySelectorAll('input')) input.disabled = savingTeam;
  showTeamHint();
}

async function loadPeople() {
  const current = ++teamRun;
  $('team-error').textContent = saveProblem;
  showTeamStatus('Checking GitHub');
  try {
    const answer = await github.getPeople();
    if (current !== teamRun) return;
    people = answer;
    drawPeople();
  } catch (error) {
    if (current !== teamRun) return;
    showTeamStatus();
    $('team-error').textContent = error.message;
  }
}

function openTeam() {
  showScreen('team');
  $('team-replace').hidden = true;
  $('team-path').textContent = `${TEAM_PATH} in ${project}`;
  $('people-link').href = `https://github.com/${project}/settings/access`;
  showAsk();
  $('team-close').focus({ preventScroll: true });
  scrollTo(0, 0);
  if (!savingTeam) loadPeople();
}

function closeTeam() {
  showScreen('board');
  showAsk();
  $('open-team').focus();
}

async function saveTeam(replace = false) {
  if (savingTeam || !people) return;
  const current = ++teamRun; // A look that is still on its way is older than what comes back
  const sent = new Map(picks);
  const name = project;
  savingTeam = true;
  $('team-error').textContent = saveProblem = '';
  $('team-replace').hidden = true;
  showTeamStatus();
  let result;
  try {
    result = await github.saveTeam(Object.fromEntries(sent), replace);
  } catch (error) {
    result = { saved: false, message: error.message };
  }
  savingTeam = false;
  const left = name === project ? picks : otherPicks.get(name);
  if (result.saved && left) for (const [login, level] of sent) if (left.get(login) === level) left.delete(login);
  if (current !== teamRun) { // Another project by now
    showTeamStatus();
    if (!$('team').hidden) loadPeople();
    return;
  }
  if (result.roster) people = result.roster;
  setTeam(result.team);
  drawPeople();
  if (result.saved) showTeamStatus(picks.size ? '' : result.message);
  else $('team-error').textContent = saveProblem = result.message;
  if (result.ask) {
    $('team-replace').hidden = false;
    $('replace-no').focus();
  }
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
  following = [];
  loading = false;
  forgetTeam();
  otherPicks.clear();
  changing.clear();
  messages.clear();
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
  showScreen(null);
  $('ask').hidden = $('my-role').hidden = $('tabs').hidden = $('open-team').hidden = $('hint').hidden = true;
  $('my-name').textContent = '';
  setAvatar($('my-avatar'), null);
  try {
    const user = await github.getMe();
    if (current !== visit) return;
    me = user;
  } catch (error) {
    if (current !== visit) return;
    // Offline at start: stay signed in and offer to try again
    showScreen('board');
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
  $('tabs').hidden = false;
  loadFollowing();
  const saved = readJSON(PROJECT_KEY);
  if (typeof saved === 'string' && saved) openBoard(saved);
  else openPicker();
}

function openBoard(name) {
  if (name !== project) {
    if (picks.size) otherPicks.set(project, picks);
    project = name;
    localStorage.setItem(PROJECT_KEY, JSON.stringify(name));
    pulls = [];
    checkedAt = null;
    forgetTeam();
    picks = otherPicks.get(name) || picks;
    otherPicks.delete(name);
  }
  showScreen('board');
  showAsk();
  $('change-project').hidden = false;
  render();
  load();
}

async function openPicker() {
  const current = visit;
  showScreen('picker');
  showAsk();
  $('picker-cancel').hidden = !project;
  $('picker-error').textContent = '';
  $('no-projects').hidden = true;
  $('picker-reload').disabled = true;
  $('picker-reload').textContent = 'Checking GitHub';
  try {
    const names = (await github.getProjects()).map(item => item.name);
    if (current !== visit) return;
    loadFollowing();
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
$('picker-cancel').addEventListener('click', () => showScreen('board'));
$('open-projects').addEventListener('click', () => { if ($('picker').hidden) openPicker(); });
$('open-settings').addEventListener('click', () => { if ($('settings').hidden) openSettings(); });
for (const id of ['settings-close', 'settings-back']) $(id).addEventListener('click', closeSettings);
$('open-team').addEventListener('click', () => { if ($('team').hidden) openTeam(); });
$('hint-team').addEventListener('click', openTeam);
for (const id of ['team-close', 'team-back']) $(id).addEventListener('click', closeTeam);
window.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' || !event.altKey || event.ctrlKey || event.shiftKey) return;
  const back = ['settings-back', 'team-back'].map($).find(button => button.checkVisibility());
  if (!back) return;
  event.preventDefault();
  back.click();
});
$('team-save').addEventListener('click', () => saveTeam());
$('replace-yes').addEventListener('click', () => saveTeam(true));
$('replace-no').addEventListener('click', () => {
  $('team-replace').hidden = true;
  $('team-save').focus();
});
$('people-link').addEventListener('click', () => { toGitHub = true; });
$('set-notifications').addEventListener('change', choose(github.setNotifications, $('set-notifications')));
const setSound = useSound(() => github.setSound($('set-sound').value));
$('set-sound').addEventListener('change', () => {
  if ($('set-sound').value !== 'try-me') return setSound();
  isTryMe = true;
  $('sound-error').textContent = '';
  showSound(soundState);
});
const playSound = useSound(github.playSound), tryMe = useSound(github.tryMe);
$('play-sound').addEventListener('click', () => (isTryMe ? tryMe : playSound)());
$('test-notification').addEventListener('click', async () => {
  const button = $('test-notification');
  button.disabled = true;
  $('test-result').textContent = '';
  try {
    const { isTaken } = await github.testNotification();
    $('windows-settings').hidden = false; // Windows does not always say that it is turned off there
    $('test-result').textContent = isTaken ? "Sent. Don't see it? Check Do not disturb and CRMatcher in Windows' settings, and the list next to the clock." : 'Windows did not take it.';
  } catch (error) {
    $('test-result').textContent = error.message;
  }
  button.disabled = false;
});
$('windows-settings').addEventListener('click', () => github.openWindowsSettings().catch(error => { $('test-result').textContent = error.message; }));
$('pick-sound').addEventListener('click', useSound(github.pickSound));
$('remove-sound').addEventListener('click', () => { useSound(github.removeSound)(); $('set-sound').focus(); });
$('set-start').addEventListener('change', choose(github.setStartWithWindows, $('set-start')));
const answerAsk = on => () => github.setNotifications(on).then(showNotifications, error => showNotice(error.message));
$('ask-on').addEventListener('click', answerAsk(true));
$('ask-off').addEventListener('click', answerAsk(false));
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
github.onTeam(news => { if (me && news.project === project) setTeam(news.team); });
github.onNotifications(showNotifications);
github.onCheck(showCheck);

// Coming back from GitHub: look for new projects, or look again if the last check is over a minute old
window.addEventListener('focus', () => {
  if (!me) return;
  if (!$('team').hidden) {
    if (toGitHub && !savingTeam) loadPeople();
    toGitHub = false;
  } else if (!$('picker').hidden) {
    if (!$('picker-reload').disabled) openPicker();
  } else if (project && !$('board').hidden && !loading && checkedAt && Date.now() - checkedAt > 60000) {
    load();
  }
});

github.getState().then(state => {
  $('version-text').textContent = `Version ${state.version}`;
  $('check-updates').hidden = !state.canUpdate;
  zoomSteps = state.zoomSteps;
  showZoom(state.zoom);
  showNotifications(state);
  $('install-link').href = state.installUrl;
  if (state.update) showUpdate(state.update);
  if (state.signedIn) return openSignedIn();
  openConnect(state.configured ? ''
    : 'CRMatcher is not registered on GitHub yet, so nobody can sign in. The steps are in app/README.md.');
  $('sign-in').disabled = !state.configured;
});
