'use strict';

const REFRESH_EVERY = 30 * 60 * 1000;

// Which projects someone gets notifications about. GitHub's role gives the start: a team leader (admin) follows
// the project and hears about everything, someone who can write follows it, someone who can only read does not.
// Only what a person changed is saved, so a new role on GitHub counts at once.
function createFollowing({ github, settings, now = Date.now }) {
  let projects = null; // [{ name, role }]
  let readAt = 0;
  let person = null;
  let round = 0; // Goes up on sign-out, so a late answer does not reach the next person

  async function refresh() {
    const current = round;
    const login = await github.getLogin();
    const list = await github.getProjects();
    if (current !== round) throw new Error('You signed out.');
    projects = list;
    readAt = now();
    person = login;
    return list;
  }

  // An older list is better than none while GitHub cannot be reached
  async function getProjects(maxAge) {
    if (projects && now() - readAt < maxAge) return projects;
    try {
      return await refresh();
    } catch (error) {
      if (!projects) throw error;
      return projects;
    }
  }

  function getChoices() {
    const saved = settings.get('choices');
    return saved?.login === person ? saved : { login: person, ticked: {}, everything: {} };
  }

  function describe({ name, role }) {
    const { ticked, everything } = getChoices();
    return { name, role, ticked: ticked[name] ?? role !== 'read', everything: role === 'admin' && (everything[name] ?? true) };
  }

  return {
    refresh,
    list: async (maxAge = REFRESH_EVERY) => (await getProjects(maxAge)).map(describe),
    async getFollowed() {
      return (await this.list()).filter(item => item.ticked).map(({ name, everything }) => ({ project: name, everything }));
    },
    // key: 'ticked' or 'everything'
    choose(name, key, on) {
      const project = projects?.find(item => item.name === name);
      if (!project || typeof on !== 'boolean' || !(key === 'ticked' || (key === 'everything' && project.role === 'admin'))) throw new Error('Unknown choice.');
      const choices = structuredClone(getChoices());
      choices[key][name] = on;
      settings.set({ choices });
      return projects.map(describe);
    },
    forget() {
      round++;
      projects = person = null;
    },
  };
}

module.exports = { createFollowing };
