'use strict';

// Who is reviewing a pull request. The page draws from this, and github.js checks it again before it adds someone.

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
  for (const user of pull.requested.filter(isPerson)) {
    const person = people.get(user.login) || { login: user.login, avatar: user.avatar_url };
    person.state = 'REQUESTED'; // Also covers being asked again after a review
    people.set(user.login, person);
  }
  return [...people.values()];
}

// ---------- Juniors and seniors ----------

// levels: { username in small letters: 'senior' or 'junior' }, or null when the project has no levels.
// Someone who is not in it counts as junior.
const isSenior = (levels, login) => levels[login.toLowerCase()] === 'senior';

// The two boxes (a person or null), the reviewers that did not fit, and if only a senior is still missing.
// With levels, the second box is for a senior: a senior alone leaves the first one free for a junior.
function getSlots(pull, levels) {
  const people = getReviewers(pull);
  let [first = null, second = null] = people;
  if (levels) {
    const seniors = people.filter(person => isSenior(levels, person.login));
    if (seniors.length && !seniors.includes(first) && !seniors.includes(second)) second = seniors[0];
    if (seniors.includes(first) && !seniors.includes(second)) [first, second] = [second, first];
    return { slots: [first, second], others: people.filter(person => person !== first && person !== second), needsSenior: people.length >= 2 && !seniors.length };
  }
  return { slots: [first, second], others: people.slice(2), needsSenior: false };
}

// The box this person would get: 0, 1, or -1 when there is no place for them.
// It can be 1 while two juniors fill both boxes, because a senior is still needed then.
function getPlace(pull, levels, login) {
  const { slots, needsSenior } = getSlots(pull, levels);
  if (!levels) return slots.indexOf(null);
  if (!isSenior(levels, login)) return slots[0] ? -1 : 0;
  return needsSenior || !slots[1] ? 1 : slots.indexOf(null);
}

if (typeof module !== 'undefined') module.exports = { getReviewers, getSlots, getPlace, isSenior };
