'use strict';

// Turns events from watch.js into the words of a Windows notification. Everything is plain text.

// Titles are written by other people: one line, no invisible characters, not too long
function clean(text, length = 120) {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const letters = [...line];
  return letters.length > length ? `${letters.slice(0, length - 1).join('')}…` : line;
}

function headline({ kind, actor, author, reviewer }, me) {
  const whose = author === me ? 'your pull request' : actor && actor === author ? 'their own pull request' : `${author}'s pull request`;
  const passive = { asked: author === me ? `${reviewer} is now a reviewer on your pull request` : `${reviewer === me ? 'You were' : `${reviewer} was`} asked to review ${whose}`, released: `${reviewer === me ? 'You are' : `${reviewer} is`} no longer a reviewer on ${whose}`, merged: `${whose} was merged`, closed: `${whose} was closed without merging` };
  if (!actor && passive[kind]) return passive[kind];
  switch (kind) {
    case 'opened': return `${actor} opened a pull request`;
    case 'opened-asked': return `${actor} opened a pull request and asked you to review it`;
    case 'ready': return `${author}'s pull request is ready for review`;
    case 'ready-asked': return `${author}'s pull request is ready, and you were asked to review it`;
    case 'approved': return `${actor} approved ${whose}`;
    case 'changes': return `${actor} asked for changes on ${whose}`;
    case 'commented': return `${actor} commented on ${whose}`;
    case 'asked': return actor === reviewer ? `${actor} took the review of ${whose}` : `${actor} asked ${reviewer === me ? 'you' : reviewer} to review ${whose}`;
    case 'released': return actor === reviewer ? `${actor} released the review of ${whose}` : `${actor} removed ${reviewer === me ? 'you' : reviewer} as a reviewer from ${whose}`;
    case 'merged': return `${actor} merged ${whose}`;
    case 'closed': return `${actor} closed ${whose} without merging`;
    default: return 'Something changed on GitHub';
  }
}

const COUNTS = [
  [['opened', 'opened-asked', 'ready', 'ready-asked'], 'new pull request', 'new pull requests'],
  [['asked'], 'review request', 'review requests'],
  [['released'], 'released review', 'released reviews'],
  [['approved'], 'approval', 'approvals'],
  [['changes'], 'request for changes', 'requests for changes'],
  [['commented'], 'review with comments', 'reviews with comments'],
  [['merged'], 'merged', 'merged'],
  [['closed'], 'closed', 'closed'],
];

// Gives [{ title, body, url }]. url is null for a summary: a click on that opens CRMatcher.
function toNotifications({ events, summary, me }) {
  if (!summary) {
    return events.map(event => ({
      title: clean(headline(event, me), 100).replace(/^your /, 'Your '),
      body: `${clean(event.title)}\n#${event.number} in ${event.project}`,
      url: `https://github.com/${event.project}/pull/${event.number}`,
    }));
  }
  const parts = COUNTS.map(([kinds, one, many]) => [events.filter(event => kinds.includes(event.kind)).length, one, many])
    .filter(([count]) => count).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  const projects = [...new Set(events.map(event => event.project))];
  const where = projects.length > 2 ? `${projects.length} projects` : projects.join(' and ');
  return [{ title: `${events.length} updates on GitHub`, body: clean(`${parts.join(', ')} in ${where}`, 240), url: null }];
}

// What Electron says when Windows refuses a notification: 'off' when it is turned off in Windows' settings, else a code
function toRefusal(text) {
  const code = String(text).match(/-\d{6,}/)?.[0];
  if (code === '-2143420143' || code === '-2143420140' || /settings prevent/i.test(text)) return 'off';
  return code || 'unknown';
}

module.exports = { toNotifications, toRefusal, clean };
