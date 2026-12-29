# CRMatcher for Windows

A board of open pull requests and their reviewers, with a **Sign in with GitHub** button and automatic updates.

## Set up the GitHub App (once)

On GitHub, open **Settings > Developer settings > GitHub Apps** and open or create the app:

1. **Enable Device Flow**: on. Without it nobody can sign in.
2. **Expire user authorization tokens**: on.
3. **Webhook > Active**: off.
4. **Repository permissions > Pull requests**: Read and write. GitHub adds **Metadata: Read-only** by itself.
5. **Repository permissions > Single file**: Read and write, with the path `crmatcher-database/team.json`. Nothing else. After a change to the permissions, every account that installed the app has to approve it. Until then the app still shows pull requests, but **Take review** or **Team** explains that the permission is missing.
6. **Where can this GitHub App be installed?**: **Any account** if the projects belong to an organization or to someone else, otherwise **Only on this account**.

Then fill in `src/config.js`. Both values are public:

- `GITHUB_CLIENT_ID`: the Client ID.
- `GITHUB_APP_SLUG`: the last part of the app's public link, `https://github.com/apps/...`.

The app needs no client secret and no private key. Do not create them for it.

Last, install the GitHub App on the projects it may use (**Install App** on the same page, or **Add projects on GitHub** inside CRMatcher).

## Work on it

You need Node.js 22.12 or newer. Run these in this folder:

| Command | What it does |
| --- | --- |
| `npm start` | Opens the app |
| `npm test` | Tests it against made-up GitHub answers and saves pictures of the screens |
| `npm run dist` | Builds the installer, without uploading it |
| `npm run release` | Builds the installer and uploads it to GitHub as a draft release |

Each command first copies this folder to `.crmatcher-build\app` in your user folder and works there, so OneDrive never syncs the packages or the installers. Do not run `npm install` here. To change a package version, change it in `package.json`, run `npm install --package-lock-only` here, and commit both files.

## Release an update

1. Raise `version` in `package.json`, for example from `1.0.0` to `1.1.0`.
2. Write what changed in `resources/release-notes.md`. People see this text in the update bar.
3. Commit and push.
4. Create a fine-grained token on GitHub for the CRMatcher repository only, with **Contents: Read and write**. In PowerShell, set it for this window only, then release:

   ```powershell
   $env:GH_TOKEN = Read-Host "GitHub token"
   npm run release
   ```

5. Open the repository's **Releases** page, check the draft and click **Publish release**. Installed apps find it when they open, or within half an hour. People can also click **Check for updates** at the bottom of the app. GitHub can take a few minutes to show a new release to the apps.

`latest.yml`, the `.exe` and the `.blockmap` must all stay in the release. The updater needs them.

## Good to know

- **The installer is not signed**, so Windows shows an "unknown publisher" warning. The updater checks that a download matches `latest.yml`, but anyone who can publish releases in the repository can send an update to everyone. Keep that to people you trust, with two-step login.
- **Signed update lists** (`updateManifestPublicKey`) exist only in the test versions of electron-builder 27. Version 26, which this app uses, does not have them.
- **If the repository becomes private, updates stop**, because the app downloads them without a login.
- **What it reads**: your name, username and picture (`/user`), the projects the GitHub App is installed on, your role in them, their pull requests, the reviews, the event list of a pull request (who asked for a review, merged or closed it), the team file, and for a team leader the people in the project. Raw answers are never saved. If this changes, change the box on the sign-in screen too.
- **Roles** come from GitHub: whoever is admin of a project is its team leader in the app, everyone else is a developer. Only a team leader sees the **Everything** switch. The app reads the roles again every 30 minutes.
- **Juniors and seniors**: the levels are in `crmatcher-database/team.json` in each project, on its default branch: `{ "version": 1, "levels": { "username": "senior" } }`. Someone who is not in it is a junior, except a team leader. **Save** also writes every team leader into it as senior, because other people's apps can't see who is one. People who left stay in the file. The app reads it when a project opens, on **Refresh**, before **Take review** and, with notifications on, about every 2 minutes.
- **A team file the app can't read** (a mistake in it, or a newer version) turns the levels off. The app replaces it only after an extra question.
- **If GitHub refuses reading or saving the team file**, the board works without levels, and the Team screen shows GitHub's status and message. GitHub's documentation does not say if the Single file permission works with a person's sign-in, so try it in one project first.
- **If the default branch accepts only pull requests**, **Save** can't write the file. Allow CRMatcher or admins to skip that rule on GitHub, or change the file in a pull request.
- **Notifications** need no extra permission. The app checks the followed projects every 30 seconds, one after another. With more than 5 projects it checks less often, below a quarter of GitHub's hourly limit every 5 minutes, and below 5 percent not until the limit starts again, so the board keeps working. When nothing changed, GitHub answers "304" and does not count the request against its limit. Reviews and events are read when a pull request changed, again for half an hour after that because GitHub can list events late, and all open pull requests every 30 minutes. A request without an answer ends after 30 seconds. When GitHub asks to slow down, the app waits as long as it says.
- **What notifications save**: `news.json` in `%APPDATA%\CRMatcher` holds project names, pull request numbers and states, review and event IDs, times and usernames. No titles. Signing out or turning notifications off deletes it. `settings.json` holds the choices. Signing out removes the project choices from it, and the notifications still shown in Windows.
- **When notifications don't arrive**: the line under **Notifications** says when the last check worked, or what is wrong. **Send a test notification** goes the same way as real ones. Windows does not tell apps about Do not disturb, and may not say that CRMatcher is turned off in its settings. `log.txt` in `%APPDATA%\CRMatcher` has the last 300 lines about checks, refusals and why Try me closed, without names, titles or tokens. Signing out deletes it.
- **Sounds**: Windows plays its own sound with the notification. The app plays the funny ones and a person's own one itself, in a hidden window, and the notification is silent then. Windows does not tell apps about Do not disturb, so those also play while it is on. `tools/sounds.mjs` calculates the Stadium horn and Dun dun duuun. The DJ air horn is "DJ airhorn sound" by pfranzen, https://freesound.org/people/pfranzen/sounds/528807/, CC0, made as loud as the others. To replace a sound, replace its file in `src/ui/sounds`. **Try me** is a surprise that starts only with **Play**, is never saved as the sound and never runs for a notification. It shows a text and plays the horn at once, and YouTube's own player starts the official video as soon as it can. YouTube is contacted only after **Play**. Nothing of the song is in the app. The window has a session of its own that is emptied afterwards. YouTube's rules for the player: the app says who it is with a `Referer` of `https://` and the app ID, nothing covers the player, and the app links YouTube's Terms. If the video does not start in 5 seconds, the surprise goes on without it. A person's own file is only read: its first 5 seconds are kept as `my-sound.wav` in `%APPDATA%\CRMatcher` until **Remove my sound**, and its name is in `settings.json`.
- **Taken and released reviews**: the author hears about them, and a team leader with **Everything**. Someone who submits a review leaves GitHub's list of asked people too, so the app calls it a release only when GitHub's event list says so. If GitHub refuses that list, the app goes by the list of asked people, says only that someone is or is no longer a reviewer, and can't leave out what you did yourself on github.com.
- **Running near the clock** happens only with notifications on. The start with Windows is the entry `CRMatcher` in the Windows "Run" list. Turning notifications off or uninstalling removes it.
- **Updates while hidden**: when the window has been closed for a minute and an update is ready, it installs without a window and the app comes back hidden. It tries each version once.
- **What it changes**: **Save** writes the team file, as a commit by the team leader. **Take review** adds the person signed in as a reviewer, and **Release** takes them off. GitHub's permission also covers editing and commenting on pull requests, but the app has no code for that. **Release** shows only for reviews taken with this app on this computer. People need Triage or Write access to the project for both.
- **The installer** shows a setup window: welcome, folder and space needed, desktop shortcut, progress, open the app. It installs for the current Windows user only and never asks for an administrator. `resources/installer.nsh` holds the parts that electron-builder does not have. Updates run it without a window and keep the folder and the shortcuts.
- **The app always gets its own folder**, because updating and uninstalling delete everything in it. If someone picks a folder with other files, the installer makes a `CRMatcher` folder inside it.
- **Uninstalling** removes the app and its shortcuts. The sign-in and settings in `%APPDATA%\CRMatcher` stay.
- **Sign-in** is kept in `%APPDATA%\CRMatcher\sign-in.bin`, encrypted by Windows for that user. Signing out deletes it. To also cancel it on GitHub, use **Settings > Applications > Authorized GitHub Apps**.

## Files

- `src/config.js`: the two GitHub values
- `src/main.js`, `src/app.js`: start, the window and the calls the page may make
- `src/github.js`: sign-in, token renewal, reading, adding or removing yourself as a reviewer, and saving the team file
- `src/team.js`: the format of the team file
- `src/token-store.js`: the encrypted sign-in file
- `src/updates.js`: update checks
- `src/watch.js`: looks for news on GitHub and remembers what was there
- `src/news.js`: the words of the notifications
- `src/toasts.js`: shows a notification and finds out if Windows took it
- `src/log.js`: the small log
- `src/sounds.js`: the sound of the notifications, played by `src/ui/player.html`
- `src/surprise.js`: "Try me", with `src/ui/surprise.html`
- `src/following.js`: which projects someone follows, starting from their role on GitHub
- `src/background.js`: the icon near the clock, hiding, and updating while hidden
- `src/settings.js`: the choices about notifications
- `src/zoom.js`: the zoom steps and the remembered zoom
- `src/preload.js`: the only bridge between the page and the rest
- `src/ui/`: the page. `reviewers.js` in it decides who is reviewing and who may take which review, and `github.js` uses it too
- `resources/`: the icon, the release note and the installer pages
- `tools/work.mjs`: the commands above
