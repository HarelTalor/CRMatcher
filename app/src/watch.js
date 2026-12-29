'use strict';

// Looks at GitHub from time to time and works out what is new since the last look.
// It only reads. What it remembers is just enough to compare: numbers, states, usernames asked for a review and review IDs.

const fs = require('node:fs');

const MINUTE = 60 * 1000;
const CHECK_EVERY = MINUTE / 2;
const MANY = 5;                  // With more projects than this the checks come less often
const TEAM_EVERY = 2 * MINUTE;
const FULL_EVERY = 30 * MINUTE;  // Read all reviews again, in case GitHub's "updated" time did not move for one
const LONG_AGO = 10 * MINUTE;    // After a longer gap (sleep, offline, closed) everything becomes one summary
const OVERLAP = 10 * MINUTE;     // GitHub's lists can be a little behind
const RECENT = 30 * MINUTE;      // So long after a change GitHub's events may still come late
const LOOK_AGAIN = 2 * MINUTE;   // How often to look for them
const LOW = 0.25;                // With less than this left of GitHub's hourly limit, check only now and then
const EMPTY = 0.05;              // The rest is for what someone does in the window
const LOW_EVERY = 5 * MINUTE;
const PAUSE = 5 * MINUTE;         // For a project GitHub refuses. It grows up to FULL_EVERY, because GitHub asks not to keep trying.
const MAX_AT_ONCE = 3;
// 2: since 1.0.6 the reviewers of your own pull requests are remembered. 3: since 1.0.7 the IDs of GitHub's events are.
const FORMAT = 3;
const ASKED = 'review_requested';
const REMOVED = 'review_request_removed';
const REVIEWS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented' };

const time = text => Date.parse(text) || 0;

// ---------- What is remembered ----------

function createMemory(file) {
  return {
    load() {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        return saved?.projects ? saved : null;
      } catch {
        return null;
      }
    },
    save(value) {
      fs.writeFileSync(`${file}.new`, JSON.stringify(value));
      fs.renameSync(`${file}.new`, file);
    },
    clear() {
      fs.rmSync(file, { force: true });
      fs.rmSync(`${file}.new`, { force: true });
    },
  };
}

// ---------- The checks ----------

// getFollowed: async () => [{ project: 'owner/repo', everything: false }]
// notify: receives { me, events, summary }. summary is true when they belong in one notification.
//   Gives a list with false for each notification that Windows refused.
// onStatus: receives what getStatus() gives, after every check. log: receives short texts without names.
// checkTeam: also runs with every check, for the levels of the project on the board
function createWatch({ github, memory, getFollowed, notify, checkTeam = async () => {}, teamEvery = TEAM_EVERY, onStatus = () => {}, log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let saved = null;        // { login, projects: { name: { everything, format, since, checkedAt, fullAt, pulls } } }
  let tags = new Map();    // GitHub's ETags. An unchanged answer does not count against the limit.
  let paused = new Map();  // Projects that could not be read: { until, wait }
  let timer = null;
  let lists = new Map();   // The last answers in full, for when GitHub says that nothing changed. Never saved.
  let histories = new Map(); // { tag, events } of a pull request
  let submitted = new Map(); // Who submitted a review when
  let lookedAt = new Map();
  let pending = [];        // News that Windows did not take yet. In memory only, because it has titles.
  let settled = new Map(); // What the file keeps about a project while some of its news is pending, so a restart finds it again
  let delivered = new Set(); // The part of that news that Windows did take
  let showing = null;      // Keys of the news that Windows is getting now
  let refusals = new Set(); // Projects whose events GitHub refuses, for the log
  let teamAt = 0;
  let status = null;       // { at, problem, until, projects }: at is the last check that worked
  let lastLog = '';
  let running = false;     // Turned on
  let round = 0;           // Goes up when watching starts or stops, so a late check changes nothing
  let checking = null;
  let notBefore = 0;       // GitHub asked not to come back earlier
  const own = new Set();   // Reviews taken in the app, for when GitHub does not say who asked
  let slow = 0;            // How often in a row GitHub asked to slow down without saying for how long

  const plan = wait => {
    clearTimer(timer);
    timer = running ? setTimer(check, wait) : null;
    timer?.unref?.();
  };

  function remember(item, everything, me, reviews) {
    return {
      updated: item.updatedAt,
      open: item.open,
      closedAt: item.closedAt || undefined,
      draft: item.draft || undefined,
      asked: item.requested.filter(login => wantsAsk(item, login, everything, me)),
      reviews,
      base: item.updatedAt,
    };
  }

  // Who was asked for a review matters to that person, to the author, and with "everything"
  const wantsAsk = (item, login, everything, me) => everything || login === me || item.author === me;
  const wantsReviews = (item, everything, me) => item.open && (everything || item.author === me);

  // The first look only remembers what is there. known: what is remembered already, when only "everything" changed.
  async function firstLook(name, everything, me, known = {}) {
    const recent = await github.getActivity(name, {});
    const open = await github.getOpenActivity(name);
    const items = new Map([...recent.items, ...open].map(item => [item.number, item]));
    const pulls = {};
    for (const item of items.values()) {
      if (item.author === me && known[item.number]) { // Followed in the same way before and after
        pulls[item.number] = known[item.number];
        continue;
      }
      const reviews = wantsReviews(item, everything, me) ? (await github.getReviewIds(name, item.number)).reviews.map(review => review.id) : undefined;
      pulls[item.number] = remember(item, everything, me, reviews);
    }
    return { tag: recent.tag, items: recent.items, look: { everything, format: FORMAT, since: newest([...items.values()], ''), checkedAt: now(), fullAt: now(), pulls } };
  }

  const newest = (items, since) => items.reduce((last, item) => time(item.updatedAt) > time(last) ? item.updatedAt : last, since);

  // GitHub's events of a pull request, the oldest first. refused: GitHub does not let this person read them.
  async function readHistory(name, item) {
    const path = `${name}#${item.number}`;
    const known = histories.get(path);
    try {
      const answer = await github.getActors(name, item.number, known?.tag);
      if (answer) histories.set(path, answer);
      return { events: (answer || known).events, refused: false };
    } catch (error) {
      if (error.limited || (error.status !== 403 && error.status !== 404)) throw error;
      if (!refusals.has(name)) log(`events: refused ${error.status}`);
      refusals.add(name);
      return { events: [], refused: true };
    }
  }

  // Compares one pull request with what is remembered about it. Gives the events and the new memory.
  async function compare(name, look, item, me) {
    const { everything } = look;
    const old = look.pulls[item.number];
    const path = `${name}#${item.number}`;
    if (old && time(item.updatedAt) < time(old.updated)) return { events: [], pull: old }; // GitHub's lists can lag
    const recent = date => time(date) > time(look.since) - OVERLAP;
    const isNew = !old && recent(item.createdAt);
    const isMine = item.author === me;
    const isWide = everything || isMine; // Hears about all reviewers
    const wasTold = !!old && (old.told || !old.draft);
    const news = [];
    const add = (kind, actor, more) => {
      if (actor === me && (kind === 'asked' || kind === 'released')) log('quiet: done by this account');
      if (actor !== me) news.push({ kind, actor, project: name, number: item.number, title: item.title, author: item.author, ...more });
    };

    // A draft counts as new when it becomes ready for review, and only the first time
    const isReady = item.open && !item.draft;
    const announce = isReady && !wasTold && (isNew || !!old);
    const isIntroduced = announce && !isMine;

    // ---------- Reviews ----------

    // Also when it was closed since the last look: the review may have come just before
    const reviewers = new Set(); // Who submitted a review since the last look
    let tag;
    let reviews = old?.reviews || (isNew ? [] : undefined); // undefined: never read, so only remember what is there
    if (isWide && (item.open || old?.open || isNew)) {
      const answer = await github.getReviewIds(name, item.number, reviews && tags.get(path));
      if (answer) {
        const added = answer.reviews.filter(review => review.state !== 'PENDING' && !reviews?.includes(review.id));
        for (const review of added) reviewers.add(review.login);
        // Several comments by one person at once are one piece of news
        const seen = new Set();
        for (const review of reviews ? added : []) {
          const kind = REVIEWS[review.state];
          if (!kind || review.bot || review.login === item.author || seen.has(kind + review.login)) continue;
          seen.add(kind + review.login);
          add(kind, review.login, { id: review.id, at: review.at });
        }
        reviews = [...reviews || [], ...added.map(review => review.id)];
        tag = answer.tag;
        submitted.set(path, answer.reviews.map(({ login, at }) => ({ login, at })));
      }
    }

    // ---------- Who was asked for a review, took it or released it ----------

    const isAsked = item.requested.includes(me);
    // Also when it was closed since the last look: someone may have taken it just before
    const isFresh = now() - time(item.updatedAt) < RECENT;
    const history = (isWide && (item.open || old?.open || isNew || isFresh)) || (item.open && isAsked) ? await readHistory(name, item) : null;
    const changes = (history?.events || []).filter(event => (event.event === ASKED || event.event === REMOVED) && event.reviewer);
    // Every event counts once, by its own ID, also when GitHub lists it late or the reviewers look the same as before.
    // Older ones than the base were there before this pull request was followed.
    let base = old ? old.base ?? (time(old.askedAt) > time(old.updated) ? old.askedAt : old.updated) : isNew ? '' : item.updatedAt;
    // Submitting a review also takes the person off the list. That is not a release, even if GitHub writes it like one.
    const isSubmit = ({ actor, reviewer, at }) => (!actor || actor === reviewer)
      && (submitted.get(path) || []).some(review => review.login === reviewer && Math.abs(time(review.at) - time(at)) < MINUTE);
    const isAfterBase = event => time(event.at) > time(base);
    const fresh = changes.filter(event => isAfterBase(event) && !old?.seen?.includes(event.id));
    const last = login => changes.filter(event => event.reviewer === login).at(-1);
    const isListed = login => last(login)?.event === ASKED;
    const whoAsked = login => last(login).actor || (login === me && own.has(path) ? me : null);
    const isLoud = isMine || !item.draft; // A draft of someone else is quiet
    const waiting = []; // GitHub's lists do not agree about them yet. The next checks look again.
    let isGuess = false; // Said without an event

    if (isIntroduced) {
      const kind = isNew ? 'opened' : 'ready';
      const isTogether = isAsked && isListed(me) && whoAsked(me) === item.author;
      add(isTogether ? `${kind}-asked` : kind, item.author);
      if (isAsked && isListed(me) && !isTogether) add('asked', whoAsked(me), { reviewer: me, id: last(me).id });
    }
    if (isLoud && (old || isNew)) {
      for (const event of fresh) {
        const { reviewer, id } = event;
        const isAsk = event.event === ASKED;
        const actor = event.actor || (reviewer === me && own.has(path) ? me : null);
        if (!isWide && event !== last(me)) continue;
        if (isIntroduced && (reviewer === me ? isAsked : actor === item.author)) continue; // Part of opening it, and said above
        if (isAsk) add('asked', actor, { reviewer, id, at: event.at });
        else if (isWide && !isSubmit(event)) add('released', actor, { reviewer, id, at: event.at });
      }
      // On the list of asked people, but without an event
      const isUnsure = !!old && isMine && (look.format || 1) < 2; // An older version did not remember reviewers here
      for (const login of item.open ? item.requested.filter(login => wantsAsk(item, login, everything, me) && !old?.asked.includes(login)) : []) {
        if (isUnsure || isListed(login) || (isIntroduced && login !== me)) continue;
        if (!history.refused && now() - time(item.updatedAt) < OVERLAP) {
          waiting.push(login);
          continue;
        }
        isGuess = true;
        add('asked', login === me && own.has(path) ? me : null, { reviewer: login });
      }
    }

    // Without the events, only the list says that someone is not asked any more. GitHub also takes people off when they
    // submit a review, which is its own news.
    if (history?.refused && item.open && old?.reviews && isWide && isLoud && !isIntroduced) {
      for (const login of old.asked.filter(login => !item.requested.includes(login) && !reviewers.has(login) && !old.reviewed?.includes(login))) {
        isGuess = true;
        add('released', null, { reviewer: login });
      }
    }

    // The oldest first. What has no time of its own belongs to the opening.
    news.sort((a, b) => time(a.at) - time(b.at));

    if (!item.open && everything && (old ? old.open : recent(item.closedAt))) {
      const kind = item.merged ? 'merged' : 'closed';
      const { events } = await readHistory(name, item);
      add(kind, events.filter(event => event.event === kind).at(-1)?.actor || null);
    }

    // After a guess its event may still come, and nobody should hear about it twice
    if (!history || isGuess) base = item.updatedAt;
    const pull = { ...remember(item, everything, me, reviews), told: wasTold || announce || undefined, base };
    // Added to the older ones: GitHub may answer once more with a list from before
    if (history) pull.seen = [...new Set([...old?.seen || [], ...changes.filter(isAfterBase).map(event => event.id)])].slice(-300);
    pull.asked = pull.asked.filter(login => !waiting.includes(login));
    // Reviewed, but still on the list of asked people: leaving it later is not a release
    const reviewed = [...old?.reviewed || [], ...reviewers].filter(login => item.requested.includes(login));
    if (reviewed.length && isWide) pull.reviewed = [...new Set(reviewed)];
    return { events: news, pull, tag };
  }

  async function checkProject({ project: name, everything }, me, current, events) {
    const look = saved.projects[name];
    const isCurrent = () => current === round;
    if (look) {
      // When "everything" changed, first finish what was followed both before and after
      const news = [];
      try {
        await compareProject(name, { ...look, everything: look.everything && everything }, look, me, isCurrent, news);
      } finally {
        const late = now() - look.checkedAt > LONG_AGO;
        events.push(...news.map(event => ({ ...event, late })));
      }
      if (!isCurrent()) return;
      look.checkedAt = now();
    }
    if (!look || look.everything !== everything) {
      const first = await firstLook(name, everything, me, look?.pulls);
      if (!isCurrent()) return;
      saved.projects[name] = first.look;
      tags.set(name, first.tag);
      lists.set(name, first.items);
    }
  }

  // view is look with the "everything" to use now. Changes go into look.
  async function compareProject(name, view, look, me, isCurrent, events) {
    const full = now() - look.fullAt >= FULL_EVERY || look.format !== FORMAT;
    const answer = await github.getActivity(name, { tag: lists.has(name) ? tags.get(name) : null, until: time(look.since) - OVERLAP });
    if (answer) lists.set(name, answer.items);
    const listed = lists.get(name);
    // GitHub's times are whole seconds, so also compare the rest
    const changed = listed.filter(item => {
      if (isWorthAnotherLook(name, item, view.everything, me)) return true;
      const { updated, open, closedAt, draft, asked } = look.pulls[item.number] || {};
      return JSON.stringify([updated, open, closedAt, draft, asked]) !== JSON.stringify(Object.values(remember(item, view.everything, me)).slice(0, 5));
    });
    const work = new Map(changed.map(item => [item.number, item]));
    for (const item of full ? await github.getOpenActivity(name) : []) {
      const other = work.get(item.number);
      if (!other || time(item.updatedAt) > time(other.updatedAt)) work.set(item.number, item);
    }

    for (const item of [...work.values()].sort((a, b) => a.number - b.number)) {
      const result = await compare(name, view, item, me);
      if (!isCurrent()) return;
      lookedAt.set(`${name}#${item.number}`, now());
      events.push(...result.events);
      look.pulls[item.number] = result.pull;
      if (result.tag) tags.set(`${name}#${item.number}`, result.tag); // Not earlier: after an error the reviews are needed again
    }
    // Only now is this look complete. After an error the next check reads the same list again.
    look.since = newest(listed, look.since);
    look.format = FORMAT;
    if (full) look.fullAt = now();
    if (answer) tags.set(name, answer.tag);
    for (const [number, pull] of Object.entries(look.pulls)) {
      if (pull.open || time(pull.updated) >= time(look.since) - OVERLAP) continue;
      delete look.pulls[number];
      for (const map of [tags, histories, submitted, lookedAt]) map.delete(`${name}#${number}`);
    }
  }

  // GitHub's events can come later than the change they belong to
  const isWorthAnotherLook = (name, item, everything, me) => (everything || item.author === me || (item.open && item.requested.includes(me)))
    && now() - time(item.updatedAt) < RECENT && now() - (lookedAt.get(`${name}#${item.number}`) || 0) >= LOOK_AGAIN;

  async function checkAll(current) {
    const events = [];
    let failure = null;
    const me = await github.getLogin();
    const followed = await getFollowed();
    if (current !== round) return;
    if (!saved || saved.login !== me) {
      saved = { login: me, projects: {} };
      pending = [];
      delivered = new Set();
    }
    status = { ...status, count: followed.length };
    const names = followed.map(item => item.project);
    for (const name of Object.keys(saved.projects)) if (!names.includes(name)) delete saved.projects[name];
    pending = pending.filter(event => names.includes(event.project));
    for (const name of names) if (!isPending(name)) settled.set(name, structuredClone(saved.projects[name]));

    const complete = new Set();
    for (const item of followed) {
      if (paused.get(item.project)?.until > now()) continue;
      try {
        await checkProject(item, me, current, events);
        paused.delete(item.project);
        complete.add(item.project);
      } catch (error) {
        if (!error.limited && (error.status === 403 || error.status === 404)) {
          const wait = Math.min(FULL_EVERY, 3 * (paused.get(item.project)?.wait || 0) || PAUSE);
          paused.set(item.project, { until: now() + wait, wait });
          continue;
        }
        failure = error;
        if (error.limited || !error.status) break; // Offline, limited or signed out: the others would fail too
      }
      if (current !== round) return;
    }
    if (current !== round) return;
    pending.push(...events);
    await show(me, current);
    if (current !== round) return;
    // Once everything about a project was shown, its own memory is enough
    delivered = new Set([...delivered].filter(key => isPending(JSON.parse(key)[1]) || !complete.has(JSON.parse(key)[1])));
    save();
    if (failure && (failure.limited || !failure.status)) throw failure;
    // A problem here must not disturb the news. Only when GitHub asks to slow down, the next check waits too.
    if (now() - teamAt >= teamEvery) {
      teamAt = now();
      try { await checkTeam(); } catch (error) { if (error.limited) throw error; }
      if (current !== round) return;
    }
    if (failure) throw failure;
    const refused = names.filter(name => paused.has(name));
    tell({ at: now(), detail: undefined, until: null, problem: !names.length ? 'no-project' : refused.length ? 'refused' : null, projects: refused });
  }

  const isPending = name => pending.some(event => event.project === name);

  // Only what Windows took counts as seen. With a full disk, a notification twice is better than none.
  function save(keys = delivered) {
    const projects = Object.fromEntries(Object.entries(saved.projects).map(([name, look]) => [name, isPending(name) ? settled.get(name) : look]));
    try {
      memory.save({ login: saved.login, projects, delivered: keys.size ? [...keys] : undefined });
    } catch (error) {
      console.error('Could not save:', error.message);
    }
  }

  const toKey = ({ kind, project, number, actor, reviewer, id }) => JSON.stringify([kind, project, number, id ?? [actor, reviewer]]);

  // Gives Windows the pending news. What it refuses stays pending for the next check.
  async function show(me, current) {
    const news = pending = pending.filter(event => !delivered.has(toKey(event)));
    if (!news.length) return;
    const summary = news.length > MAX_AT_ONCE || (news.length > 1 && news.some(event => event.late));
    const isFirstTry = news.some(event => !event.refused);
    showing = news.filter(event => !event.refused).map(toKey);
    let answers;
    try { answers = await notify({ me, events: news, summary }); } finally { showing = null; }
    if (current !== round) return;
    const isTaken = (event, i) => answers?.[summary ? 0 : i] !== false;
    const taken = news.filter(isTaken);
    if (isFirstTry || taken.length) log(`news: ${news.length} found, ${taken.length} taken by Windows`);
    for (const event of taken) delivered.add(toKey(event));
    pending = news.filter((event, i) => !isTaken(event, i)).map(event => ({ ...event, refused: true }));
  }

  function tell(change) {
    status = { at: null, until: null, projects: [], ...status, ...change };
    const line = status.problem ? `check: ${status.problem}${status.detail ? ` ${status.detail}` : ''}` : `check: working, projects: ${status.count}`;
    if (line !== lastLog) log(line); // Not the same line every time
    lastLog = line;
    onStatus(status);
  }

  // How long until the next check
  function getWait() {
    const budget = github.getBudget?.();
    const wait = CHECK_EVERY * Math.max(1, (status?.count || 0) / MANY);
    if (!budget || budget.resetAt <= now() || budget.left >= budget.limit * LOW) return { wait };
    if (budget.left >= budget.limit * EMPTY) return { wait: Math.max(wait, LOW_EVERY) };
    return { wait: Math.max(wait, Math.min(budget.resetAt - now() + 1000, 60 * MINUTE)), isEmpty: true };
  }

  function check() {
    if (!running) return Promise.resolve();
    if (!checking && now() < notBefore) {
      plan(notBefore - now());
      return Promise.resolve();
    }
    clearTimer(timer);
    checking ||= (async () => {
      const current = round;
      let wait;
      try {
        await checkAll(current);
        slow = 0;
        const next = getWait();
        wait = next.wait;
        if (current === round && next.isEmpty) tell({ problem: 'low', until: now() + wait });
      } catch (error) {
        console.error('Check for news failed:', error?.message); // Being offline is normal. The next check tries again.
        if (error.limited) {
          slow = error.retryAt ? 0 : slow + 1;
          wait = Math.max(CHECK_EVERY, error.retryAt ? error.retryAt - now() : Math.min(2 * MINUTE * 2 ** slow, 60 * MINUTE));
          notBefore = now() + wait;
        }
        wait ||= getWait().wait;
        if (current === round) {
          const problem = error.limited ? 'wait' : error.offline ? 'offline' : error.status ? 'github' : 'unknown';
          tell({ problem, until: error.limited ? now() + wait : null, detail: error.status });
        }
      } finally {
        checking = null;
      }
      plan(current === round ? wait : 0);
    })();
    return checking;
  }

  return {
    check,
    start() {
      if (running) return;
      running = true;
      round++;
      saved = memory.load();
      delivered = new Set(saved?.delivered);
      plan(0);
    },
    stop() {
      running = false;
      round++;
      clearTimer(timer);
      [tags, lists, histories, submitted, lookedAt, paused, settled] = Array.from({ length: 7 }, () => new Map());
      [delivered, refusals] = [new Set(), new Set()];
      pending = [];
      teamAt = 0;
      status = null;
      lastLog = '';
      own.clear();
    },
    getStatus: () => status,
    // The app is closing. What Windows has already is not news at the next start.
    quitting() { if (running && showing) save(new Set([...delivered, ...showing])); },
    // Signing out, or turning notifications off
    forget() {
      this.stop();
      saved = null;
      memory.clear();
    },
    // Taking a review in the app is not news for the person who did it
    tookReview(name, number) {
      own.add(`${name}#${number}`);
      const pull = saved?.projects[name]?.pulls[number];
      if (pull && !pull.asked.includes(saved.login)) pull.asked.push(saved.login);
    },
    releasedReview(name, number) {
      own.delete(`${name}#${number}`);
      const pull = saved?.projects[name]?.pulls[number];
      if (pull) pull.asked = pull.asked.filter(login => login !== saved.login);
    },
  };
}

module.exports = { createWatch, createMemory };
