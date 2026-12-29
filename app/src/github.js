'use strict';

// Sign-in and reading from GitHub. Runs in the main process only, so tokens never reach the page.

const DEVICE_CODE_URL = 'https://github.com/login/device/code';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const API = 'https://api.github.com';
const REFRESH_EARLY = 5 * 60 * 1000; // Renew a token that has less than this left
const OFFLINE = 'Could not reach GitHub. Check your internet connection.';

class SignedOutError extends Error {}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new Error('cancelled'));
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')); }, { once: true });
});

// store: { load(), save(session), clear() }. save() returns false when it could not save safely.
function createGitHub({ clientId, fetch, store, onSignedOut = () => {}, now = Date.now, sleep = wait }) {
  let session = store.load(); // { accessToken, refreshToken, expiresAt }
  let refreshing = null;
  let signIn = null;          // AbortController of the sign-in that is waiting

  // ---------- Sign-in (device flow) ----------

  async function post(url, fields) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, ...fields }).toString(),
      });
    } catch {
      throw new Error(OFFLINE);
    }
    try {
      return await response.json();
    } catch {
      throw new Error(`GitHub answered with an error (${response.status}). Try again later.`);
    }
  }

  function toSession(answer) {
    return {
      accessToken: answer.access_token,
      refreshToken: answer.refresh_token || null,
      expiresAt: answer.expires_in ? now() + answer.expires_in * 1000 : null,
    };
  }

  // Returns the code to show, and a promise that ends when the person approved it on GitHub
  async function startSignIn() {
    cancelSignIn();
    const controller = signIn = new AbortController();
    const answer = await post(DEVICE_CODE_URL, { scope: 'offline_access' });
    if (controller.signal.aborted) throw new Error('cancelled');
    if (!answer.device_code) throw new Error(signInError(answer.error));
    const finished = waitForApproval(answer, controller.signal).finally(() => {
      if (signIn === controller) signIn = null;
    });
    return { userCode: String(answer.user_code), expiresAt: now() + answer.expires_in * 1000, finished };
  }

  async function waitForApproval({ device_code, interval = 5, expires_in }, signal) {
    const end = now() + expires_in * 1000;
    let seconds = interval;
    while (true) {
      await sleep(seconds * 1000, signal);
      if (now() >= end) throw new Error(signInError('expired_token'));
      let answer;
      try {
        answer = await post(TOKEN_URL, { device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
      } catch {
        continue; // A short network problem should not end the sign-in
      }
      if (signal.aborted) throw new Error('cancelled');
      if (answer.access_token) {
        session = toSession(answer);
        return { saved: store.save(session) };
      }
      if (answer.error === 'slow_down') seconds = Math.max(Number(answer.interval) || 0, seconds + 5);
      else if (answer.error !== 'authorization_pending') throw new Error(signInError(answer.error));
    }
  }

  function signInError(code) {
    switch (code) {
      case 'expired_token':
      case 'incorrect_device_code':
      case 'bad_verification_code': return 'The code expired. Start again to get a new one.';
      case 'access_denied': return 'The sign-in was cancelled on GitHub.';
      case 'device_flow_disabled': return 'Device Flow is turned off in the settings of the CRMatcher app on GitHub.';
      case 'incorrect_client_credentials':
      case 'Not Found': return 'GitHub does not know this app. Check GITHUB_CLIENT_ID in config.js.';
      default: return 'GitHub could not start the sign-in. Try again later.';
    }
  }

  function cancelSignIn() {
    signIn?.abort();
    signIn = null;
  }

  function signOut() {
    cancelSignIn();
    session = null;
    store.clear();
  }

  function endSession(message) {
    signOut();
    onSignedOut(message);
    return new SignedOutError(message);
  }

  // ---------- Tokens ----------

  // GitHub accepts each refresh token once, so all callers share one refresh and the new token is saved at once
  function refresh() {
    refreshing ||= (async () => {
      const old = session;
      const answer = await post(TOKEN_URL, { grant_type: 'refresh_token', refresh_token: old.refreshToken });
      if (session !== old) throw new SignedOutError('You signed out.');
      if (answer.access_token) {
        session = toSession(answer);
        store.save(session);
      } else if (answer.error === 'bad_refresh_token') {
        throw endSession('Your sign-in expired. Sign in again.');
      } else {
        throw new Error('GitHub could not renew the sign-in. Try again later.');
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function getToken() {
    if (!session) throw new SignedOutError('You are not signed in.');
    const old = session.expiresAt && session.expiresAt - now() < REFRESH_EARLY;
    if (refreshing || (old && session.refreshToken)) await refresh();
    return session.accessToken;
  }

  // ---------- Reading (GET only, api.github.com only) ----------

  async function get(path, retry = true) {
    const token = await getToken();
    let response;
    try {
      response = await fetch(API + path, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new Error(OFFLINE);
    }
    if (response.ok) return response.json();
    if (response.status === 401) {
      if (!session) throw new SignedOutError('You signed out.');
      // Someone else may have renewed it already while this request was on its way
      if (retry && session.accessToken !== token) return get(path, false);
      if (retry && session.refreshToken) {
        await refresh();
        return get(path, false);
      }
      throw endSession('GitHub did not accept the sign-in. Sign in again.');
    }
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
      throw new Error('GitHub is limiting requests right now. Try again later.');
    }
    if (response.status === 404 || response.status === 403) {
      throw new Error('CRMatcher cannot read this project. Check that the CRMatcher app is still installed on it on GitHub.');
    }
    throw new Error(`GitHub answered with an error (${response.status}). Try again later.`);
  }

  async function getAll(path, key) {
    const items = [];
    for (let page = 1; ; page++) {
      const answer = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      const batch = key ? answer[key] : answer;
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  const toUser = user => user && { login: user.login, type: user.type, avatar_url: user.avatar_url };

  function checkProject(project) {
    if (typeof project !== 'string' || !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(project)) throw new Error('Unknown project.');
    return project;
  }

  function checkNumber(number) {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Unknown pull request.');
    return number;
  }

  async function getMe() {
    const user = await get('/user');
    return { login: user.login, name: user.name || user.login, avatar: user.avatar_url };
  }

  // Only the projects where the CRMatcher app is installed
  async function getProjects() {
    const installations = (await getAll('/user/installations', 'installations')).filter(item => !item.suspended_at);
    const lists = await Promise.all(installations.map(item =>
      getAll(`/user/installations/${Number(item.id)}/repositories`, 'repositories')));
    const names = new Set(lists.flat().filter(repo => !repo.archived).map(repo => repo.full_name));
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  async function getPulls(project) {
    const list = await getAll(`/repos/${checkProject(project)}/pulls?state=open&sort=created&direction=desc`);
    return list.map(item => ({
      number: item.number,
      title: item.title,
      author: item.user?.login || 'ghost',
      authorAvatar: item.user?.avatar_url,
      draft: item.draft,
      createdAt: item.created_at,
      requested: (item.requested_reviewers || []).map(toUser),
    }));
  }

  async function getReviews(project, number) {
    const list = await getAll(`/repos/${checkProject(project)}/pulls/${checkNumber(number)}/reviews`);
    return list.map(item => ({ user: toUser(item.user), state: item.state }));
  }

  return {
    isSignedIn: () => !!session,
    startSignIn, cancelSignIn, signOut, getMe, getProjects, getPulls, getReviews,
  };
}

module.exports = { createGitHub };
