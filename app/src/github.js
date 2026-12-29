'use strict';

// Sign-in, reading, adding or removing yourself as a reviewer, and saving the team file. Runs in the
// main process only, so tokens never reach the page.

const { getReviewers, getSlots, getPlace, isSenior } = require('./ui/reviewers');
const { clean } = require('./news');
const { TEAM_PATH, LEVELS, MAX_BYTES, isObject, parseTeam, buildTeam, getSha } = require('./team');

const DEVICE_CODE_URL = 'https://github.com/login/device/code';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const API = 'https://api.github.com';
const REFRESH_EARLY = 5 * 60 * 1000; // Renew a token that has less than this left
const OFFLINE = 'Could not reach GitHub. Check your internet connection.';

class SignedOutError extends Error {}

const LIMITED = 'GitHub is limiting requests right now. Try again later.';
const NOT_APPROVED = "The project's owner has to approve CRMatcher's new permission on GitHub.";
const UNCLEAR = "There was no clear answer from GitHub, so CRMatcher can't tell if this was saved.";
const MOVED = 'This project has a new name or owner on GitHub. Choose it again under Change project.';
const CHANGED = 'Someone changed the levels on GitHub in the meantime, so nothing was saved. Your choices are still marked here. Check the list and save again.';
const TOO_LARGE = 'The team file is too large.';
const PATIENCE = 30 * 1000; // A request without an answer after this has failed. Without it, one lost request would stop the checks for good.
const BLOCKED_PAUSE = 30 * 60 * 1000; // GitHub asks not to keep trying what it does not allow

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new Error('cancelled'));
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')); }, { once: true });
});

// store: { load(), save(session), clear() }. save() returns false when it could not save safely.
function createGitHub({ clientId, fetch, store, onSignedOut = () => {}, now = Date.now, sleep = wait, patience = PATIENCE }) {
  let session = store.load(); // { accessToken, refreshToken, expiresAt }
  let refreshing = null;
  let signIn = null;          // AbortController of the sign-in that is waiting
  let account = 0;            // Goes up with every sign-in and sign-out
  let login = null;           // Username of the person signed in
  let board = null;           // { project, numbers } of the list the page got last
  let boardRun = 0;
  const changing = new Set(); // Pull requests with a change on its way
  let teamFiles = new Map();  // project -> its team file as it was read last, see readTeamFile()
  let roster = null;          // { project, people, file } that the Team screen got last
  let rosterRun = 0;
  let saving = false;
  const saves = new Map();    // project -> number of saves, so an older answer does not replace a save

  function forgetPerson() {
    account++;
    boardRun++;
    rosterRun++;
    login = board = roster = null;
    teamFiles = new Map();
  }

  // Gives a function that stops the work when someone signed out or in since now
  function watchAccount() {
    const from = account;
    return () => { if (from !== account) throw new SignedOutError('You signed out.'); };
  }

  // A request with its whole answer, or an error when that takes too long. Not for the two writes: they are never cut off.
  async function request(url, options, longest = patience) {
    const controller = new AbortController();
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('No answer')); }, longest);
    });
    const answer = async () => {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const body = await response.arrayBuffer();
      return new Response([204, 304].includes(response.status) ? null : body, { status: response.status, headers: response.headers });
    };
    try { return await Promise.race([answer(), late]); } finally { clearTimeout(timer); }
  }

  // ---------- Sign-in (device flow) ----------

  // Longer than reading: a new token that arrives after we stopped waiting is lost
  async function post(url, fields) {
    let response;
    try {
      response = await request(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, ...fields }).toString(),
      }, 2 * patience);
    } catch {
      throw Object.assign(new Error(OFFLINE), { offline: true });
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
        forgetPerson();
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
    forgetPerson();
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

  const get = async path => (await read(path)).json();

  // What is left of the requests GitHub allows per hour
  let budget = null; // { left, limit, resetAt }
  function readBudget(headers) {
    const [left, limit, reset] = ['remaining', 'limit', 'reset'].map(name => Number(headers.get(`x-ratelimit-${name}`) ?? NaN));
    if (headers.get('x-ratelimit-resource') === 'core' && left >= 0 && limit > 0 && reset > 0) budget = { left, limit, resetAt: reset * 1000 };
  }

  // With a tag from an earlier answer, GitHub may answer 304: nothing changed
  async function read(path, tag, retry = true) {
    const token = await getToken();
    let response;
    try {
      response = await request(API + path, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, ...(tag && { 'If-None-Match': tag }) },
      });
    } catch {
      throw Object.assign(new Error(OFFLINE), { offline: true });
    }
    readBudget(response.headers);
    if (response.ok || (tag && response.status === 304)) return response;
    if (response.status === 401) {
      if (!session) throw new SignedOutError('You signed out.');
      // Someone else may have renewed it already while this request was on its way
      if (retry && session.accessToken !== token) return read(path, tag, false);
      if (retry && session.refreshToken) {
        await refresh();
        return read(path, tag, false);
      }
      throw endSession('GitHub did not accept the sign-in. Sign in again.');
    }
    const limit = await getLimit(response.clone());
    if (limit) throw Object.assign(new Error(LIMITED), limit);
    if (response.status === 404 || response.status === 403) {
      throw Object.assign(new Error('CRMatcher cannot read this project. Check that the CRMatcher app is still installed on it on GitHub.'), { status: response.status, reason: await readReason(response) });
    }
    throw Object.assign(new Error(`GitHub answered with an error (${response.status}). Try again later.`), { status: response.status, reason: await readReason(response) });
  }

  // GitHub's status and its own short message, as plain text on one line
  async function readReason(response) {
    const text = await response.json().then(answer => clean(answer?.message), () => '');
    return text ? `${response.status}: ${text}` : String(response.status);
  }

  const isRefused = ({ status, limited }) => !limited && status >= 400 && status < 500;

  // { limited, retryAt } when GitHub asks to slow down. retryAt is null when it does not say until when.
  async function getLimit(response) {
    const { status, headers } = response;
    if (status !== 403 && status !== 429) return null;
    const after = Number(headers.get('retry-after'));
    const empty = headers.get('x-ratelimit-remaining') === '0';
    // Sometimes only the text of a 403 says that it is about a limit
    if (status === 403 && !after && !empty && !/rate limit/i.test(await response.text().catch(() => ''))) return null;
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
    return { limited: true, retryAt: after ? now() + after * 1000 : empty && reset ? reset : null };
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
    const from = account;
    const user = await get('/user');
    if (from === account) login = user.login;
    return { login: user.login, name: user.name || user.login, avatar: user.avatar_url };
  }

  const toRole = permissions => permissions?.admin ? 'admin' : permissions?.push ? 'write' : 'read';

  // Only the projects where the CRMatcher app is installed, with this person's role on GitHub:
  // 'admin' (team leader), 'write' or 'read'
  async function getProjects() {
    const installations = (await getAll('/user/installations', 'installations')).filter(item => !item.suspended_at);
    const lists = await Promise.all(installations.map(item =>
      getAll(`/user/installations/${Number(item.id)}/repositories`, 'repositories')));
    const roles = new Map(lists.flat().filter(repo => !repo.archived).map(({ full_name, permissions }) => [full_name, toRole(permissions)]));
    return [...roles].map(([name, role]) => ({ name, role })).sort((a, b) => a.name.localeCompare(b.name));
  }

  const toPull = item => ({
    number: item.number,
    title: item.title,
    author: item.user?.login || 'ghost',
    authorAvatar: item.user?.avatar_url,
    draft: item.draft,
    createdAt: item.created_at,
    closed: item.state === 'closed',
    requested: (item.requested_reviewers || []).map(toUser),
  });

  async function getPulls(project) {
    checkProject(project);
    const current = ++boardRun;
    if (board?.project !== project) board = null;
    const list = await getAll(`/repos/${project}/pulls?state=open&sort=created&direction=desc`);
    if (current === boardRun) board = { project, numbers: new Set(list.map(item => item.number)) };
    return list.map(toPull);
  }

  async function getReviews(project, number) {
    const list = await getAll(`/repos/${checkProject(project)}/pulls/${checkNumber(number)}/reviews`);
    return list.map(item => ({ user: toUser(item.user), state: item.state }));
  }

  async function getPull(project, number) {
    const [item, reviews] = await Promise.all([
      get(`/repos/${checkProject(project)}/pulls/${checkNumber(number)}`), getReviews(project, number)]);
    return { ...toPull(item), reviews };
  }

  // ---------- Reading for notifications (see watch.js) ----------

  const toActivity = item => ({
    number: item.number,
    title: item.title,
    author: item.user?.login || 'ghost',
    draft: !!item.draft,
    open: item.state === 'open',
    merged: !!item.merged_at,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    closedAt: item.closed_at,
    requested: (item.requested_reviewers || []).filter(user => user.type !== 'Bot').map(user => user.login),
  });

  // Pull requests in any state, the last changed first, back to the time "until". Null when nothing changed since the tag.
  async function getActivity(project, { tag, until } = {}) {
    const path = `/repos/${checkProject(project)}/pulls?state=all&sort=updated&direction=desc&per_page=100`;
    const response = await read(path, tag);
    if (response.status === 304) return null;
    const items = await response.json();
    let batch = items;
    for (let page = 2; until && page <= 10 && batch.length === 100 && Date.parse(batch.at(-1).updated_at) > until; page++) {
      batch = await get(`${path}&page=${page}`);
      items.push(...batch);
    }
    return { items: items.map(toActivity), tag: response.headers.get('etag') };
  }

  const getOpenActivity = async project =>
    (await getAll(`/repos/${checkProject(project)}/pulls?state=open&sort=created&direction=desc`)).map(toActivity);

  // Null when nothing changed since the tag
  async function getReviewIds(project, number, tag) {
    const path = `/repos/${checkProject(project)}/pulls/${checkNumber(number)}/reviews`;
    const response = await read(`${path}?per_page=100`, tag);
    if (response.status === 304) return null;
    const list = await response.json();
    const long = list.length === 100; // The tag covers the first page only, so a long list is always read in full
    const all = long ? await getAll(path) : list;
    return {
      tag: long ? null : response.headers.get('etag'),
      reviews: all.map(item => ({ id: item.id, state: item.state, login: item.user?.login || 'ghost', bot: item.user?.type === 'Bot', at: item.submitted_at })),
    };
  }

  // Who asked for reviews, took them back, merged or closed. Null when nothing changed since the tag.
  async function getActors(project, number, tag) {
    const path = `/repos/${checkProject(project)}/issues/${checkNumber(number)}/events`;
    const response = await read(`${path}?per_page=100`, tag);
    if (response.status === 304) return null;
    const first = await response.json();
    const long = first.length === 100; // As with the reviews
    const list = long ? await getAll(path) : first;
    list.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id); // The order is not documented
    return {
      tag: long ? null : response.headers.get('etag'),
      events: list.map(item => ({
        id: item.id, event: item.event, actor: item.actor?.login || null, at: item.created_at,
        reviewer: item.requested_reviewer?.type === 'Bot' ? null : item.requested_reviewer?.login || null,
      })),
    };
  }

  const getLogin = async () => login || (await getMe()).login;

  // ---------- The team file: who is junior and who is senior ----------

  const getTeamUrl = project => `/repos/${checkProject(project)}/contents/${TEAM_PATH}`;

  // What the owner of the project allowed CRMatcher to do there. Null when GitHub does not say.
  async function getPermissions(project) {
    const owner = project.split('/')[0].toLowerCase();
    const installations = await getAll('/user/installations', 'installations').catch(() => []);
    const item = installations.find(one => one.account?.login?.toLowerCase() === owner);
    if (!item?.permissions) return null;
    const paths = item.single_file_paths || (item.single_file_name ? [item.single_file_name] : null);
    return { pulls: item.permissions.pull_requests, file: !paths || paths.includes(TEAM_PATH) ? item.permissions.single_file : undefined };
  }

  // { project, status, problem, sha, data, levels, tag, readAt, admin, leaders }. status is 'ok', 'none' (no file yet),
  // 'unreadable' (not a team file this version understands) or 'blocked' (GitHub refused, see problem).
  // admin and leaders (usernames) come from other requests and stay until they are known better.
  async function readTeamFile(project) {
    const check = watchAccount();
    const save = saves.get(project);
    const old = teamFiles.get(project);
    const file = { project, status: 'none', problem: '', sha: null, data: null, levels: null, tag: null, readAt: now(), admin: old?.admin, leaders: old?.leaders };
    try {
      const response = await read(getTeamUrl(project), old?.tag);
      if (response.status === 304) {
        Object.assign(file, old, { readAt: now() });
      } else {
        const item = await response.json(); // A list when it is a folder
        const parsed = item?.type === 'file' && item.encoding === 'base64' ? parseTeam(Buffer.from(String(item.content), 'base64')) : null;
        const sha = item?.type === 'file' && item.sha || null;
        Object.assign(file, { status: parsed ? 'ok' : 'unreadable', sha, tag: response.headers.get('etag') }, parsed);
      }
    } catch (error) {
      if (!isRefused(error)) throw error;
      // GitHub also answers 404 when the permission is missing. After "no file" it does not have to be asked again.
      if (error.status !== 404 || old?.status !== 'none') {
        const permissions = await getPermissions(project);
        const missing = !!permissions && !permissions.file;
        if (error.status !== 404 || missing) {
          file.status = 'blocked';
          file.problem = `GitHub refused reading ${TEAM_PATH} (${error.reason}).${missing ? ` ${NOT_APPROVED}` : ''}`;
        }
      }
    }
    check();
    if (save !== saves.get(project)) return teamFiles.get(project); // Saved while this was on its way
    teamFiles.set(project, file);
    return file;
  }

  async function getRole(project) {
    const repo = await get(`/repos/${checkProject(project)}`);
    // Reading follows GitHub to the new name, but a change is never sent on to another address
    if (repo.full_name && repo.full_name.toLowerCase() !== project.toLowerCase()) throw new Error(MOVED);
    return toRole(repo.permissions);
  }

  // What the board needs: { status, levels, admin }. levels is null without a file that can be used.
  async function getTeam(project) {
    const [me, role, file] = await Promise.all([
      getLogin(), getRole(project).catch(error => { if (!isRefused(error)) throw error; }), readTeamFile(project)]);
    file.admin = role === 'admin';
    return toTeam(file, me);
  }

  // A team leader is always senior, also before anyone saved it. Only team leaders can see who the others are.
  const toTeam = ({ status, levels, admin, leaders = [] }, me) => ({
    status, admin: !!admin,
    levels: status === 'ok' ? { ...levels, ...Object.fromEntries((admin ? [...leaders, me] : []).map(name => [name.toLowerCase(), 'senior'])) } : null,
  });

  // For the check in the background: { project, team } of the project on the board, or null
  async function checkTeam() {
    const old = teamFiles.get(board?.project);
    if (!old || (old.status === 'blocked' && now() - old.readAt < BLOCKED_PAUSE)) return null;
    const me = await getLogin();
    const file = await readTeamFile(old.project);
    file.admin ??= await getRole(old.project) === 'admin';
    return { project: old.project, team: toTeam(file, me) };
  }

  // Everyone in the project, for a team leader
  async function readRoster(project) {
    const [role, file, list] = await Promise.all([
      getRole(project), readTeamFile(project), getAll(`/repos/${checkProject(project)}/collaborators`).catch(error => {
        throw isRefused(error) ? new Error(`GitHub refused reading the people in this project (${error.reason}).`) : error;
      })]);
    file.admin = role === 'admin';
    file.leaders = list.filter(user => user.permissions?.admin).map(user => user.login);
    const people = [...new Map(list.filter(user => user.type !== 'Bot').map(user => [user.login, user])).values()]
      .map(user => ({ login: user.login, avatar: user.avatar_url, role: toRole(user.permissions) }))
      .sort((a, b) => a.login.localeCompare(b.login));
    return { project, file, people };
  }

  // { project, status, problem, people: [{ login, avatar, role, level, unsaved }] }. unsaved: a team leader who
  // is not a senior in the file, so other people's apps don't know it.
  const toPeople = ({ project, file, people }) => ({
    project,
    status: file.status,
    problem: file.problem || '',
    people: people.map(person => ({
      ...person, level: person.role === 'admin' ? 'senior' : isSenior(file.levels || {}, person.login) ? 'senior' : 'junior',
      unsaved: person.role === 'admin' && file.status === 'ok' && !isSenior(file.levels, person.login),
    })),
  });

  async function getPeople() {
    if (!board) throw new Error('Open the project again first.');
    const current = ++rosterRun;
    const fresh = await readRoster(board.project);
    if (!fresh.file.admin) throw new Error('Only a team leader can choose the levels.');
    if (current === rosterRun) roster = fresh;
    return toPeople(fresh);
  }

  // ---------- Writing: yourself as a reviewer, and the team file ----------

  // Adds or removes a reviewer. It is sent once and never repeated.
  async function sendReviewer(method, project, number, me) {
    const token = await getToken();
    let response;
    try {
      response = await fetch(`${API}/repos/${checkProject(project)}/pulls/${checkNumber(number)}/requested_reviewers`, {
        method,
        redirect: 'error',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reviewers: [me] }),
      });
    } catch {
      throw new Error(OFFLINE);
    }
    if (response.ok) return response.json().catch(() => null);
    throw new Error(await explain(response, project));
  }

  async function explain(response, project) {
    const { status } = response;
    if (status === 401) return 'GitHub did not accept the sign-in, so nothing changed. Try again.';
    if (await getLimit(response)) return LIMITED;
    if (status === 422) return 'GitHub did not accept this. Reviewers must be collaborators in the project.';
    if (status !== 403 && status !== 404) return `GitHub answered with an error (${status}). Try again later.`;
    // Either the app or the person is not allowed to
    const permission = (await getPermissions(project))?.pulls;
    if (permission === 'write') return "You don't have permission to choose reviewers in this project. Ask its owner for write access.";
    if (permission) return "CRMatcher can't add reviewers in this project yet. Its owner has to approve the new permission on GitHub.";
    return "GitHub didn't allow this. Either the owner has not approved CRMatcher's new permission, or you don't have write access to the project.";
  }

  function whyNot(pull, me, levels) {
    if (pull.closed) return 'This pull request is closed.';
    if (pull.author === me) return "You can't review your own pull request.";
    const reviewers = getReviewers(pull);
    if (reviewers.some(person => person.login === me)) return 'You are already a reviewer here.';
    if (getPlace(pull, levels, me) >= 0) return '';
    const { slots, needsSenior } = getSlots(pull, levels);
    return levels && !isSenior(levels, me) && (needsSenior || !slots[1])
      ? 'Only a senior can take the second review, and you are a junior in this project.'
      : 'Two other people took this review first.';
  }

  // Answers { pull, changed, message, team }: what GitHub says now. pull is null when it could not be read.
  async function changeReview(method, number) {
    if (!board?.numbers.has(number)) throw new Error('Unknown pull request.');
    if (changing.has(number)) throw new Error('This is already on its way.');
    const { project } = board;
    const checkAccount = watchAccount();
    const want = method === 'POST';
    changing.add(number);
    try {
      const me = await getLogin();
      const isRight = pull => !!pull && pull.requested.some(user => user.login === me) === want;

      const [before, team] = await Promise.all([getPull(project, number), want ? getTeam(project) : undefined]);
      checkAccount();
      if (isRight(before)) return { pull: before, changed: false, message: '', team };
      const reason = want ? whyNot(before, me, team.levels) : before.closed ? 'This pull request is closed.' : '';
      if (reason) return { pull: before, changed: false, message: reason, team };

      let answer = null;
      let message = '';
      try {
        const item = await sendReviewer(method, project, number, me);
        if (item?.number === number) answer = { ...toPull(item), reviews: before.reviews };
      } catch (error) {
        message = error.message;
      }
      checkAccount();
      let pull = await getPull(project, number).catch(() => null);
      checkAccount();
      // GitHub's answer to the change counts when reading it again fails or is a moment behind
      if (!isRight(pull) && isRight(answer)) pull = answer;
      if (!pull) return { pull, changed: false, team, message: "CRMatcher can't tell if this worked, because GitHub didn't answer. Click Refresh to check." };
      if (!isRight(pull)) return { pull, changed: false, team, message: message || 'GitHub did not change the reviewers. Try again later.' };

      const now = getReviewers(pull).map(person => person.login);
      const lost = want ? getReviewers(before).map(person => person.login).filter(name => !now.includes(name)) : [];
      return { pull, changed: true, project, team, message: lost.length ? `You were added, but ${lost.join(' and ')} is no longer a reviewer on GitHub.` : '' };
    } finally {
      changing.delete(number);
    }
  }

  const takeReview = number => changeReview('POST', number);
  const releaseReview = number => changeReview('DELETE', number);

  // Saves the team file, on the project's default branch. It is sent once and never repeated.
  async function sendTeam(project, bytes, sha, checkAccount) {
    const token = await getToken();
    checkAccount();
    let response;
    try {
      response = await fetch(API + getTeamUrl(project), {
        method: 'PUT',
        redirect: 'error',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: 'Update the CRMatcher team levels', content: bytes.toString('base64'), ...(sha && { sha }) }),
      });
    } catch {
      throw Object.assign(new Error(UNCLEAR), { unclear: true });
    }
    if (response.status >= 500) throw Object.assign(new Error(UNCLEAR), { unclear: true });
    if (!response.ok) {
      const limit = await getLimit(response.clone());
      const reason = await readReason(response);
      const advice = limit ? LIMITED : await adviseSave(response.status, reason, project);
      throw new Error(`GitHub refused saving ${TEAM_PATH} (${reason}). Nothing was saved. ${advice}`.trim());
    }
  }

  // What someone can do about a refused save
  async function adviseSave(status, reason, project) {
    if (status === 401) return 'Try again.';
    if (status === 413 || /too large/i.test(reason)) return TOO_LARGE;
    if ([403, 409, 422].includes(status) && /protected branch|repository rule|ruleset|through a pull request/i.test(reason)) {
      return "The project's main branch only accepts changes through pull requests, so CRMatcher can't save there. An admin can allow it in the branch rules on GitHub.";
    }
    if (status !== 403 && status !== 404) return '';
    const permissions = await getPermissions(project);
    if (!permissions) return "Either the owner has not approved CRMatcher's new permission, or you can't change files in this project.";
    return permissions.file === 'write' ? '' : NOT_APPROVED;
  }

  // The people and levels someone picked on the Team screen: { username: 'junior' or 'senior' }
  function checkPicks(picks, { people, file }) {
    if (!isObject(picks)) throw new Error('Unknown choice.');
    const known = new Set([...people.map(person => person.login.toLowerCase()), ...Object.keys(file.levels || {})]);
    const entries = Object.entries(picks);
    if (!entries.every(([login, level]) => known.has(login.toLowerCase()) && LEVELS.includes(level))) throw new Error('Unknown choice.');
    return entries;
  }

  // Answers { saved, message, ask, team, roster }. ask is true when the file can't be read and would be replaced:
  // that needs a clear yes, which comes back as replace. The project is the one on the board.
  async function saveTeam(picks, replace) {
    if (!roster || roster.project !== board?.project) throw new Error('Open the team again before you save.');
    if (saving) throw new Error('This is already on its way.');
    const seen = roster;
    const { project } = seen;
    const chosen = checkPicks(picks, seen);
    const checkAccount = watchAccount();
    saving = true;
    try {
      const me = await getLogin();
      let fresh = await readRoster(project).catch(error => { throw new Error(`${error.message} Nothing was saved.`); });
      checkAccount();
      const answer = (saved, message, more) => {
        if (board?.project === project) {
          rosterRun++;
          roster = fresh;
        }
        return { saved, message, ask: false, team: toTeam(fresh.file, me), roster: toPeople(fresh), ...more };
      };
      const { file } = fresh;
      if (!file.admin) return answer(false, 'Only a team leader can save the levels. You are not an admin of this project on GitHub.');
      if (file.status === 'blocked') return answer(false, `${file.problem} Nothing was saved.`);

      // Team leaders are written down too, because other people's apps can't always see who is one
      const leaders = fresh.people.filter(person => person.role === 'admin').map(person => [person.login, 'senior']);
      const names = new Set(leaders.map(([login]) => login.toLowerCase()));
      const changes = [...chosen.filter(([login]) => !names.has(login.toLowerCase())), ...leaders];
      if (file.status === 'ok' && changes.every(([login, level]) => file.levels[login.toLowerCase()] === level)) return answer(true, 'Everything is saved.');
      if (file.sha !== seen.file.sha) return answer(false, CHANGED);
      if (file.status === 'unreadable') {
        if (!file.sha) return answer(false, `There is something else at ${TEAM_PATH} in this project. Remove it on GitHub first.`);
        if (replace !== true) return answer(false, '', { ask: true });
      }

      const bytes = buildTeam(file.data, changes);
      if (bytes.length > MAX_BYTES) return answer(false, `${TOO_LARGE} Nothing was saved.`);
      const sha = getSha(bytes);
      let problem = null;
      try {
        await sendTeam(project, bytes, file.sha, checkAccount);
      } catch (error) {
        problem = error;
      }
      checkAccount();
      if (problem) {
        // Look at what is there now: a lost answer may still have been a save
        const after = await readTeamFile(project).catch(() => null);
        checkAccount();
        if (!after || after.status === 'blocked') return answer(false, problem.unclear ? `${UNCLEAR} Look here again later.` : problem.message);
        Object.assign(after, { admin: true, leaders: file.leaders });
        if (after.sha !== sha) {
          const changed = after.sha !== file.sha;
          fresh = { ...fresh, file: after };
          if (!problem.unclear) return answer(false, changed ? CHANGED : problem.message);
          return answer(false, `${UNCLEAR} ${changed ? 'The file there is different now. Check the list and save again.' : 'The file there still looks the same as before. Look here again in a minute.'}`);
        }
      }
      saves.set(project, (saves.get(project) || 0) + 1);
      fresh = { ...fresh, file: { project, status: 'ok', sha, ...parseTeam(bytes), tag: null, readAt: now(), admin: true, leaders: file.leaders } };
      teamFiles.set(project, fresh.file);
      return answer(true, 'Saved.');
    } finally {
      saving = false;
    }
  }

  return {
    isSignedIn: () => !!session,
    startSignIn, cancelSignIn, signOut, getMe, getProjects, getPulls, getReviews,
    takeReview, releaseReview,
    getTeam, checkTeam, getPeople, saveTeam,
    getLogin, getActivity, getOpenActivity, getReviewIds, getActors, getBudget: () => budget,
  };
}

module.exports = { createGitHub };
