// Runs the app, its tests and its builds from a copy outside OneDrive, so node_modules and
// the installers are never synced, and the build tools get a path with plain letters.
// Use: node tools/work.mjs start | test | dist | release

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = path.join(os.homedir(), '.crmatcher-build', 'app');
const command = process.argv[2];

function stop(message) {
  console.error(message);
  process.exit(1);
}

function run(file, args) {
  const result = spawnSync(process.execPath, [file, ...args], { cwd: work, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!['start', 'test', 'dist', 'release'].includes(command)) stop('Use: npm start, npm test, npm run dist or npm run release');

if (command === 'release') {
  const config = createRequire(import.meta.url)('../src/config.js');
  if (Object.values(config).some(value => value.includes('PUT_'))) stop('Fill in src/config.js first. See README.md.');
  if (!process.env.GH_TOKEN) stop('Set GH_TOKEN first. See "Release an update" in README.md.');
}

// Copy the source
fs.mkdirSync(work, { recursive: true });
for (const name of ['src', 'test', 'resources', 'package.json', 'package-lock.json']) {
  fs.rmSync(path.join(work, name), { recursive: true, force: true });
  fs.cpSync(path.join(source, name), path.join(work, name), { recursive: true });
}

// Install the packages when the lock file changed
const lock = createHash('sha256').update(fs.readFileSync(path.join(work, 'package-lock.json'))).digest('hex');
const mark = path.join(work, 'node_modules', '.lock-hash');
if (!fs.existsSync(mark) || fs.readFileSync(mark, 'utf8') !== lock) {
  const result = spawnSync('npm ci --no-audit --no-fund', { cwd: work, stdio: 'inherit', shell: true });
  if (result.status !== 0) stop('npm ci failed.');
  fs.writeFileSync(mark, lock);
}

const electron = 'node_modules/electron/cli.js';
const builder = 'node_modules/electron-builder/cli.js';
if (command === 'start') run(electron, ['.']);
if (command === 'test') {
  run('--test', ['test/github.test.js', 'test/team.test.js', 'test/updates.test.js', 'test/watch.test.js']);
  run(electron, ['-r', './test/off-screen.js', 'test/sound.js']);
  // The second run starts with the data the first one left
  const data = process.env.CRM_TEST_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'crmatcher-test-'));
  run(electron, ['-r', './test/off-screen.js', 'test/window.js']);
  run(electron, ['-r', './test/off-screen.js', 'test/restart.js']);
  run(electron, ['-r', './test/off-screen.js', 'test/background.js']);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
if (command === 'dist') run(builder, ['--win', '--publish', 'never']);
if (command === 'release') run(builder, ['--win', '--publish', 'always']);
if (command === 'dist' || command === 'release') console.log(`The installer is in ${path.join(work, 'dist')}`);
