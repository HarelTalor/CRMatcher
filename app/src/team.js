'use strict';

// The team file in each project: who is junior and who is senior. Here is only its format. github.js reads and saves it.
// { "version": 1, "levels": { "username": "senior" or "junior" } }

const { createHash } = require('node:crypto');

const TEAM_PATH = 'crmatcher-database/team.json';
const LEVELS = ['junior', 'senior'];
const MAX_BYTES = 500 * 1000;

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

// Gives { data, levels }, or null for anything this version does not understand. Usernames in "levels" are in small letters.
function parseTeam(bytes) {
  let data;
  try {
    if (bytes.length > MAX_BYTES) return null;
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isObject(data) || data.version !== 1 || !isObject(data.levels)) return null;
  const entries = Object.entries(data.levels).map(([login, level]) => [login.toLowerCase(), level]);
  const levels = Object.fromEntries(entries);
  // The same person twice, in different letters, could mean two levels
  if (Object.keys(levels).length !== entries.length || !entries.every(([, level]) => LEVELS.includes(level))) return null;
  return { data, levels };
}

// The new file. Everything else that was in the old one stays. changes: [[login, level]]
function buildTeam(data, changes) {
  const { version, levels: old = {}, ...others } = data || {};
  const levels = new Map(Object.entries(old).map(([login, level]) => [login.toLowerCase(), [login, level]]));
  for (const [login, level] of changes) {
    const key = login.toLowerCase();
    levels.set(key, [levels.get(key)?.[0] || login, level]);
  }
  const sorted = [...levels].sort(([a], [b]) => a < b ? -1 : 1).map(([, entry]) => entry);
  return Buffer.from(`${JSON.stringify({ version: 1, levels: Object.fromEntries(sorted), ...others }, null, 2)}\n`);
}

// The name Git gives this content, so a lost answer can be compared with what is on GitHub
const getSha = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

module.exports = { TEAM_PATH, LEVELS, MAX_BYTES, isObject, parseTeam, buildTeam, getSha };
