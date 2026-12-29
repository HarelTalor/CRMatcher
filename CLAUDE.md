# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

CRMatcher is a Windows app (Electron) that shows the open pull requests of one GitHub project as rows of three connected boxes: pull request, first reviewer, second reviewer. People sign in with GitHub (device flow), and the app updates itself from GitHub Releases. All code is in `app/`. It has no page framework and no page build step.

## Commands

Run in `app/`: `npm start`, `npm test`, `npm run dist` (installer, no upload), `npm run release` (uploads a draft release). `app/README.md` explains them, the GitHub App settings and how to release. `tools/work.mjs` runs everything in a copy at `.crmatcher-build\app` in the user folder, so OneDrive never syncs the packages. Do not run `npm install` in `app/`.

`npm test` runs the logic tests and `test/sound.js`, then opens the real window against made-up GitHub answers (`test/window.js`), then opens it again to check what is remembered (`test/restart.js`). It saves pictures of the screens in `shots` in that copy. `test/off-screen.js` keeps every test window outside the screens and without focus, because someone may be working: load it with `-r` when running one test by hand.

## History

The project began as a Next.js app (still on `origin/test`), then became an offline board in one `index.html`. The Windows app replaced it. Most of `.gitignore` is left over from Next.js.

## Architecture

**Main process and page.** `src/main.js` hands the real Electron parts to `start()` in `src/app.js`, so tests can pass stand-ins. The page in `src/ui/` has no Node and no network access. It gets everything through the named calls in `src/preload.js`.

**GitHub.** `src/github.js` does the sign-in, renews tokens and reads. GitHub accepts each refresh token once, so all callers share one refresh. `src/token-store.js` keeps the sign-in in one file, encrypted by Windows.

**Screens.** `openConnect()`, `openPicker()` and `openBoard()` switch between static blocks in `src/ui/index.html`. After sign-in, `showScreen()` shows one of them and marks its tab. Only the rows and the project list are built in JavaScript: `render()` redraws all rows, `renderRow()` redraws one pull request. With more than 12 pull requests, `#rows` gets the `compact` class.

**Loading.** `load()` fetches the open pull requests, draws them, then fetches the reviews of each one, six at a time. `run` goes up with every load and `visit` with every sign-in and sign-out, and late answers from an older one are dropped. It runs on open, on Refresh, and when the window gets focus more than a minute after the last check. If a request fails, the rows already shown stay.

**Reviewers.** `getReviewers()` works out each person's state from GitHub's reviews and review requests. Bots and the author are left out, a comment does not replace an approval or a request for changes, and being asked again resets the person to waiting. `getSlots()` picks the two people for the boxes and counts the rest as "more". `getPlace()` says which box someone may take.

**Taking a review.** "Take review" and "Release" call `takeReview()` and `releaseReview()` in `src/github.js`, which add or remove the signed-in person as a requested reviewer. The page sends only a pull request number; the project and username come from the main process. The pull request is read again before and after the change, and a change is never repeated by itself. `getReviewers()` is in `src/ui/reviewers.js` because the main process uses it too. "Release" shows only for reviews taken on this computer.

**Juniors and seniors.** Each project has `crmatcher-database/team.json` on its default branch. `src/team.js` holds the format, `getTeam()`, `getPeople()` and `saveTeam()` in `src/github.js` read and save it. The rules are in `src/ui/reviewers.js`: the second review is for seniors, and a senior alone shows in the second box. `takeReview()` checks them again with fresh levels. Without a valid file, or when GitHub refuses the reading, `levels` is null and there are no levels. `saveTeam()` works only for the project on the board, checks the admin role again, never overwrites a file that changed since the Team screen read it, and replaces an unreadable one only after a question. Unknown fields and people stay in the file. Unsaved choices stay per project until sign-out or quitting.

**Roles.** `getProjects()` in `src/github.js` gives each project with the person's GitHub role. Admin is team leader, everyone else is developer. `src/following.js` turns that into the followed projects and saves only what the person changed, so a new role counts at once.

**Notifications.** `src/watch.js` checks the followed projects every 30 seconds (slower with more than 5, or when GitHub's hourly limit runs low) and compares them with `news.json`. The team file of the project on the board is read every 2 minutes and sent to the page. The first look at a project, or at a new "everything" choice, only remembers. Who was asked, took or released a review comes from GitHub's event list, once per event ID: `base` and `seen` of each pull request say which are old, and recent pull requests are looked at again because events can come late. News counts as seen only when Windows took it. Refused news waits in `pending`, in memory only, while the file keeps the older state (`settled`) and the keys of what was shown (`delivered`). `src/toasts.js` waits a moment after Electron's `show`, because a refusal can come after it. `src/news.js` makes the texts. ETags are kept in memory only. Titles are never saved.

**Status and log.** `getStatus()` in `src/watch.js` feeds the "Last check" line under Notifications, and the test button there uses the same `notify()` as real news. `src/log.js` keeps the last 300 lines in `log.txt`: fixed words, numbers and codes only, never a name, title or token. It is deleted on sign-out. Every read has a time limit (`request()` in `src/github.js`), because one request without an answer would stop the checks for good.

**Sounds.** Windows plays the default sound. `src/sounds.js` plays the funny ones and a person's own one in a hidden window with `src/ui/player.html`, which has its own policy, and the notification is silent then. `tools/sounds.mjs` makes the files in `src/ui/sounds/`, except the DJ air horn (CC0, see `app/README.md`). The repository is public: add only sounds that are free to share, and never known songs. "Try me" (`src/surprise.js`) covers the screen after Play, never for a real notification, in a window with its own session that always closes from the main process. It plays the video in YouTube's own player: nothing of the song goes into the repository, and nothing may cover the player. Someone's own file is only read by the main process, which keeps the first 5 seconds as `my-sound.wav`. Tests pass `isMuted`.

**Releases.** A person who submits a review also leaves GitHub's list of asked people. `src/watch.js` calls it a release only with a `review_request_removed` event that does not belong to a review the same person just submitted, or when GitHub refuses the events and there is no new review. `format` in `news.json` goes up when it starts to remember something new, so old things are not shown as news.

**Near the clock.** With notifications on, `src/background.js` hides the window instead of closing it and installs a waiting update after a minute hidden. `--hidden` starts without a window. The app ID for Windows is `appId` in `package.json`, next to the same value under `build`.

**Updates and installer.** `src/updates.js` checks at the start, every 30 minutes and on request. Only a requested check reports a failure. `resources/installer.nsh` adds our pages to electron-builder's setup window. Test it only with a separate app ID and name, never over someone's installed CRMatcher.

**Storage.** In the app's data folder: `sign-in.bin` (encrypted tokens), `zoom.json`, `settings.json`, `news.json` while notifications are on, `log.txt`, and `my-sound.wav` for someone's own sound. In `localStorage`: `crmatcher_project_v1`, `crmatcher_taken_v1`, and `crmatcher_theme_v1` only while the chosen mode differs from the computer's.

## Rules

- Every read goes through `get()` in `src/github.js`: GET only, api.github.com only. There are two writes, both only after a click. `sendReviewer()`, used by `takeReview()` and `releaseReview()`: only the person's own username. `sendTeam()`, used by `saveTeam()`: only `crmatcher-database/team.json`. Do not add another write without asking the owner.
- Tests use made-up answers. Never test a write against the real GitHub.
- Tokens stay in the main process. Never pass one through `src/preload.js`, and never put a client secret or private key in the app.
- GitHub's raw answers must not reach the disk, so requests use `cache: 'no-store'`.
- If what the app reads changes, change the box on the sign-in screen and `README.md` too.
- Titles and names are written by other people. Build elements with `el()`, which uses text nodes; do not use `innerHTML`.
- The Content-Security-Policy in `src/app.js` lists the only hosts the page may contact. Links open only github.com, YouTube's and Google's terms, and `src/surprise.js` one video. A button opens Windows' notification settings. Only the surprise window contacts YouTube.

## Styling

The look is a hand-drawn whiteboard: thick outlines, uneven corners, and Playpen Sans Hebrew, which covers Latin and Hebrew. Colours are CSS variables at the top of `src/ui/style.css`, each written as `light-dark(light, dark)`. The mode follows the computer until the user picks one with the `.theme-button`, which sets `data-theme` on `<html>`. Outlines stay in the ink colour, and the fill of a box carries meaning: yellow is waiting for review, purple is waiting for fixes, red is asked for changes, green is approved, blue is your own started or dismissed review, dashed is empty. Titles can be in Hebrew, so keep `dir="auto"` on them. Nothing may be cut off or covered from 50 to 200 percent zoom, also in the smallest window; `test/window.js` checks this.
