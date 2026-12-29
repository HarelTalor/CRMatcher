'use strict';

// Looks at GitHub from time to time and works out what is new since the last look.
// It only reads. What it remembers is just enough to compare: numbers, states, usernames asked for a review and review IDs.

const fs = require('node:fs');

const MINUTE = 60 * 1000;
const CHECK_EVERY = 2 * MINUTE;
const FULL_EVERY = 30 * MINUTE;  // Read all reviews again, in case GitHub's "updated" time did not move for one
const LONG_AGO = 10 * MINUTE;    // After a longer gap (sleep, offline, closed) everything becomes one summary
const OVERLAP = 10 * MINUTE;     // GitHub's lists can be a little behind
const MAX_AT_ONCE = 3;
const FORMAT = 2;                // Since 1.0.6 the reviewers of your own pull requests are remembered too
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
// checkTeam: also runs with every check, for the levels of the project on the board
function createWatch({ github, memory, getFollowed, notify, checkTeam = async () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let saved = null;        // { login, projects: { name: { everything, format, since, checkedAt, fullAt, pulls } } }
  let tags = new Map();    // GitHub's ETags. An unchanged answer does not count against the limit.
  let pausedUntil = new Map(); // Projects that could not be read
  let timer = null;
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
    };
  }

  // Who was asked for a review matters to that person, to the author, and with "everything"
  const wantsAsk = (item, login, everything, me) => everything || login === me || item.author === me;
  const wantsReviews = (item, everything, me) => item.open && (everything || item.author === me);

  // The first look only remembers what is there
  async function firstLook(name, everything, me) {
    const recent = await github.getActivity(name, {});
    const open = await github.getOpenActivity(name);
    const items = new Map([...recent.items, ...open].map(item => [item.number, item]));
    const pulls = {};
    for (const item of items.values()) {
      const reviews = wantsReviews(item, everything, me) ? (await github.getReviewIds(name, item.number)).reviews.map(review => review.id) : undefined;
      pulls[item.number] = remember(item, everything, me, reviews);
    }
    return { tag: recent.tag, look: { everything, format: FORMAT, since: newest([...items.values()], ''), checkedAt: now(), fullAt: now(), pulls } };
  }

  const newest = (items, since) => items.reduce((last, item) => time(item.updatedAt) > time(last) ? item.updatedAt : last, since);

  // The last event of a kind: { actor, at }, or null when GitHub does not say
  async function readHistory(name, item) {
    try {
      const events = await github.getActors(name, item.number);
      return (kind, reviewer) => events.filter(entry => entry.event === kind && (!reviewer || entry.reviewer === reviewer)).at(-1) || null;
    } catch (error) {
      if (!error.limited && (error.status === 403 || error.status === 404)) return Object.assign(() => null, { refused: true });
      throw error;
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
    const wasTold = !!old && (old.told || !old.draft);
    let askedAt = old?.askedAt;
    const undecided = []; // People GitHub's lists do not agree about yet. The next checks look again.
    const waiting = [];
    const waitingFrom = old?.waitingFrom ?? old?.updated;
    let tag;
    const events = [];
    const add = (kind, actor, more) => {
      if (actor !== me) events.push({ kind, actor, project: name, number: item.number, title: item.title, author: item.author, ...more });
    };
    let history = null;
    const findLast = async (...what) => (history ||= await readHistory(name, item))(...what);
    const findAsk = async login => {
      const ask = await findLast('review_requested', login);
      if (ask && time(ask.at) > time(askedAt)) askedAt = ask.at;
      return { at: ask?.at, actor: ask?.actor || (login === me && own.has(path) ? me : null) };
    };

    // A draft counts as new when it becomes ready for review, and only the first time
    const isReady = item.open && !item.draft;
    const announce = isReady && !wasTold && (isNew || !!old);
    if (announce && item.author !== me) {
      const kind = isNew ? 'opened' : 'ready';
      const ask = item.requested.includes(me) ? await findAsk(me) : null;
      if (ask?.actor === item.author) add(`${kind}-asked`, item.author);
      else {
        add(kind, item.author);
        if (ask) add('asked', ask.actor, { reviewer: me });
      }
    } else if ((isReady || (item.open && item.author === me)) && (old || isNew)) {
      for (const login of item.requested.filter(login => wantsAsk(item, login, everything, me))) {
        const known = !!old?.asked.includes(login);
        if (known && item.updatedAt === old.updated) continue;
        const before = Math.max(time(old?.updated), time(old?.askedAt));
        const ask = await findAsk(login);
        // Still on the list: asked again only if there is a newer request
        // An older version did not remember reviewers here, so then only a newer request counts too
        const isUnsure = !!old && item.author === me && look.format !== FORMAT;
        if (known || isUnsure) {
          if (time(ask.at) > before) add('asked', ask.actor, { reviewer: login });
          continue;
        }
        // The event list can be late. An older request must not be taken for this one.
        const removed = await findLast('review_request_removed', login);
        const isLate = !history.refused && (!ask.at || time(ask.at) < time(waitingFrom) || time(removed?.at) > time(ask.at));
        if (!isLate || ask.actor === me) add('asked', ask.actor, { reviewer: login });
        else if (now() - time(item.updatedAt) < OVERLAP) waiting.push(login);
        else add('asked', null, { reviewer: login });
      }
    }

    // Also when it was closed since the last look: the review may have come just before
    const reviewers = new Set(); // Who submitted a review since the last look
    let reviews = old?.reviews || (isNew ? [] : undefined); // undefined: never read, so only remember what is there
    if ((everything || item.author === me) && (item.open || old?.open || isNew)) {
      const answer = await github.getReviewIds(name, item.number, reviews && tags.get(path));
      if (answer) {
        const fresh = answer.reviews.filter(review => review.state !== 'PENDING' && !reviews?.includes(review.id));
        for (const review of fresh) reviewers.add(review.login);
        // Several comments by one person at once are one piece of news
        const seen = new Set();
        for (const review of reviews ? fresh : []) {
          const kind = REVIEWS[review.state];
          if (!kind || review.bot || review.login === item.author || seen.has(kind + review.login)) continue;
          seen.add(kind + review.login);
          add(kind, review.login);
        }
        reviews = [...reviews || [], ...fresh.map(review => review.id)];
        tag = answer.tag;
      }
    }

    // Someone who was asked is not on the list any more. GitHub also takes people off when they submit a review,
    // which is its own news.
    if (old && item.open && (item.author === me || (everything && isReady && !announce))) {
      for (const login of old.asked.filter(login => !item.requested.includes(login) && !reviewers.has(login))) {
        const removed = await findLast('review_request_removed', login);
        const ask = await findLast('review_requested', login);
        if (removed && time(removed.at) >= time(ask?.at)) add('released', removed.actor, { reviewer: login });
        else if (history.refused && old.reviews && !old.reviewed?.includes(login)) add('released', null, { reviewer: login });
        else if (now() - time(item.updatedAt) < OVERLAP) undecided.push(login);
      }
    }

    if (!item.open && everything && (old ? old.open : recent(item.closedAt))) {
      const kind = item.merged ? 'merged' : 'closed';
      add(kind, (await findLast(kind))?.actor || null);
    }
    const pull = { ...remember(item, everything, me, reviews), told: wasTold || announce || undefined, askedAt };
    pull.asked = [...pull.asked.filter(login => !waiting.includes(login)), ...undecided];
    if (waiting.length) pull.waitingFrom = waitingFrom || '';
    // Reviewed, but still on the list of asked people: leaving it later is not a release
    const reviewed = [...old?.reviewed || [], ...reviewers].filter(login => item.requested.includes(login));
    if (reviewed.length && (everything || item.author === me)) pull.reviewed = [...new Set(reviewed)];
    return { events, pull, tag, undecided: undecided.length + waiting.length > 0 };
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
      const first = await firstLook(name, everything, me);
      if (!isCurrent()) return;
      saved.projects[name] = first.look;
      tags.set(name, first.tag);
    }
  }

  // view is look with the "everything" to use now. Changes go into look.
  async function compareProject(name, view, look, me, isCurrent, events) {
    const full = now() - look.fullAt >= FULL_EVERY || look.format !== FORMAT;
    const answer = await github.getActivity(name, { tag: tags.get(name), until: time(look.since) - OVERLAP });
    const listed = answer?.items || [];
    // GitHub's times are whole seconds, so also compare the rest
    const changed = listed.filter(item => {
      const { updated, open, closedAt, draft, asked } = look.pulls[item.number] || {};
      return JSON.stringify([updated, open, closedAt, draft, asked]) !== JSON.stringify(Object.values(remember(item, view.everything, me)).slice(0, 5));
    });
    const work = new Map(changed.map(item => [item.number, item]));
    for (const item of full ? await github.getOpenActivity(name) : []) {
      const other = work.get(item.number);
      if (!other || time(item.updatedAt) > time(other.updatedAt)) work.set(item.number, item);
    }

    let isUndecided = false;
    for (const item of [...work.values()].sort((a, b) => a.number - b.number)) {
      const result = await compare(name, view, item, me);
      if (!isCurrent()) return;
      events.push(...result.events);
      look.pulls[item.number] = result.pull;
      if (result.tag) tags.set(`${name}#${item.number}`, result.tag); // Not earlier: after an error the reviews are needed again
      isUndecided ||= result.undecided;
    }
    // Only now is this look complete. After an error the next check reads the same list again.
    look.since = newest(listed, look.since);
    look.format = FORMAT;
    if (full) look.fullAt = now();
    if (isUndecided) tags.delete(name); // So the next check gets the list again
    else if (answer) tags.set(name, answer.tag);
    for (const [number, pull] of Object.entries(look.pulls)) {
      if (pull.open || time(pull.updated) >= time(look.since) - OVERLAP) continue;
      delete look.pulls[number];
      tags.delete(`${name}#${number}`);
    }
  }

  async function checkAll(current) {
    const events = [];
    let failure = null;
    const me = await github.getLogin();
    const followed = await getFollowed();
    if (current !== round) return;
    if (!saved || saved.login !== me) saved = { login: me, projects: {} };
    const names = followed.map(item => item.project);
    for (const name of Object.keys(saved.projects)) if (!names.includes(name)) delete saved.projects[name];

    for (const item of followed) {
      if ((pausedUntil.get(item.project) || 0) > now()) continue;
      try {
        await checkProject(item, me, current, events);
        pausedUntil.delete(item.project);
      } catch (error) {
        if (!error.limited && (error.status === 403 || error.status === 404)) {
          pausedUntil.set(item.project, now() + FULL_EVERY); // GitHub asks not to keep trying these
          continue;
        }
        failure = error;
        if (error.limited || !error.status) break; // Offline, limited or signed out: the others would fail too
      }
      if (current !== round) return;
    }
    if (current !== round) return;
    // Before notifying, so nothing is shown twice. With a full disk, a notification is better than nothing.
    try { memory.save(saved); } catch (error) { console.error('Could not save:', error.message); }
    if (events.length) notify({ me, events, summary: events.length > MAX_AT_ONCE || (events.length > 1 && events.some(event => event.late)) });
    if (failure && (failure.limited || !failure.status)) throw failure;
    // A problem here must not disturb the news. Only when GitHub asks to slow down, the next check waits too.
    try { await checkTeam(); } catch (error) { if (error.limited) throw error; }
    if (failure) throw failure;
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
      let wait = CHECK_EVERY;
      try {
        await checkAll(current);
        slow = 0;
      } catch (error) {
        console.error('Check for news failed:', error?.message); // Being offline is normal. The next check tries again.
        if (error.limited) {
          slow = error.retryAt ? 0 : slow + 1;
          wait = Math.max(CHECK_EVERY, error.retryAt ? error.retryAt - now() : Math.min(CHECK_EVERY * 2 ** slow, 60 * MINUTE));
          notBefore = now() + wait;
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
      plan(0);
    },
    stop() {
      running = false;
      round++;
      clearTimer(timer);
      tags = new Map();
      pausedUntil = new Map();
      own.clear();
    },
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
