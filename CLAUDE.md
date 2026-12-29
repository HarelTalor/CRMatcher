# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

CRMatcher is a Windows app (Electron) that shows the open pull requests of one GitHub project as rows of three connected boxes: pull request, first reviewer, second reviewer. People sign in with GitHub (device flow), and the app updates itself from GitHub Releases. All code is in `app/`. It has no page framework and no page build step.

## Commands

Run in `app/`: `npm start`, `npm test`, `npm run dist` (installer, no upload), `npm run release` (uploads a draft release). `app/README.md` explains them, the GitHub App settings and how to release. `tools/work.mjs` runs everything in a copy at `.crmatcher-build\app` in the user folder, so OneDrive never syncs the packages. Do not run `npm install` in `app/`.

`npm test` runs the logic tests, then opens the real window against made-up GitHub answers (`test/window.js`), then opens it again to check what is remembered (`test/restart.js`). It saves pictures of the screens in `shots` in that copy.

## History

The project began as a Next.js app (still on `origin/test`), then became an offline board in one `index.html`. The Windows app replaced it. Most of `.gitignore` is left over from Next.js.

## Architecture

**Main process and page.** `src/main.js` hands the real Electron parts to `start()` in `src/app.js`, so tests can pass stand-ins. The page in `src/ui/` has no Node and no network access. It gets everything through the named calls in `src/preload.js`.

**GitHub.** `src/github.js` does the sign-in, renews tokens and reads. GitHub accepts each refresh token once, so all callers share one refresh. `src/token-store.js` keeps the sign-in in one file, encrypted by Windows.

**Screens.** `openConnect()`, `openPicker()` and `openBoard()` switch between static blocks in `src/ui/index.html`. Only the rows and the project list are built in JavaScript: `render()` redraws all rows, `renderRow()` redraws one pull request. With more than 12 pull requests, `#rows` gets the `compact` class.

**Loading.** `load()` fetches the open pull requests, draws them, then fetches the reviews of each one, six at a time. `run` goes up with every load and `visit` with every sign-in and sign-out, and late answers from an older one are dropped. It runs on open, on Refresh, and when the window gets focus more than a minute after the last check. If a request fails, the rows already shown stay.

**Reviewers.** `getReviewers()` works out each person's state from GitHub's reviews and review requests. Bots and the author are left out, a comment does not replace an approval or a request for changes, and being asked again resets the person to waiting. `getSlots()` picks the two people for the boxes and counts the rest as "more". `getPlace()` says which box someone may take.

**Taking a review.** "Take review" and "Release" call `takeReview()` and `releaseReview()` in `src/github.js`, which add or remove the signed-in person as a requested reviewer. The page sends only a pull request number; the project and username come from the main process. The pull request is read again before and after the change, and a change is never repeated by itself. `getReviewers()` is in `src/ui/reviewers.js` because the main process uses it too. "Release" shows only for reviews taken on this computer.

**Juniors and seniors.** Each project has `crmatcher-database/team.json` on its default branch. `src/team.js` holds the format, `getTeam()`, `getPeople()` and `saveTeam()` in `src/github.js` read and save it. The rules are in `src/ui/reviewers.js`: the second review is for seniors, and a senior alone shows in the second box. `takeReview()` checks them again with fresh levels. Without a valid file, or when GitHub refuses the reading, `levels` is null and there are no levels. `saveTeam()` works only for the project on the board, checks the admin role again, never overwrites a file that changed since the Team screen read it, and replaces an unreadable one only after a question. Unknown fields and people stay in the file.

**Roles.** `getProjects()` in `src/github.js` gives each project with the person's GitHub role. Admin is team leader, everyone else is developer. `src/following.js` turns that into the followed projects and saves only what the person changed, so a new role counts at once.

**Notifications.** `src/watch.js` checks the followed projects every 2 minutes and compares them with `news.json`. The same check reads the team file of the project on the board and sends it to the page. The first look at a project, or at a new "everything" choice, only remembers. News is saved before it is shown, so nothing shows twice. `src/news.js` makes the texts. ETags are kept in memory only. Titles are never saved.

**Near the clock.** With notifications on, `src/background.js` hides the window instead of closing it and installs a waiting update after a minute hidden. `--hidden` starts without a window. The app ID for Windows is `appId` in `package.json`, next to the same value under `build`.

**Updates and installer.** `src/updates.js` checks at the start, every 30 minutes and on request. Only a requested check reports a failure. `resources/installer.nsh` adds our pages to electron-builder's setup window. Test it only with a separate app ID and name, never over someone's installed CRMatcher.

**Storage.** In the app's data folder: `sign-in.bin` (encrypted tokens), `zoom.json`, `settings.json`, and `news.json` while notifications are on. In `localStorage`: `crmatcher_project_v1`, `crmatcher_taken_v1`, and `crmatcher_theme_v1` only while the chosen mode differs from the computer's.

## Rules

- Every read goes through `get()` in `src/github.js`: GET only, api.github.com only. There are two writes, both only after a click. `sendReviewer()`, used by `takeReview()` and `releaseReview()`: only the person's own username. `sendTeam()`, used by `saveTeam()`: only `crmatcher-database/team.json`. Do not add another write without asking the owner.
- Tests use made-up answers. Never test a write against the real GitHub.
- Tokens stay in the main process. Never pass one through `src/preload.js`, and never put a client secret or private key in the app.
- GitHub's raw answers must not reach the disk, so requests use `cache: 'no-store'`.
- If what the app reads changes, change the box on the sign-in screen and `README.md` too.
- Titles and names are written by other people. Build elements with `el()`, which uses text nodes; do not use `innerHTML`.
- The Content-Security-Policy in `src/app.js` lists the only hosts the page may contact.

## Styling

The look is a hand-drawn whiteboard: thick outlines, uneven corners, and Playpen Sans Hebrew, which covers Latin and Hebrew. Colours are CSS variables at the top of `src/ui/style.css`, each written as `light-dark(light, dark)`. The mode follows the computer until the user picks one with the `.theme-button`, which sets `data-theme` on `<html>`. Outlines stay in the ink colour, and the fill of a box carries meaning: yellow is waiting for review, purple is waiting for fixes, red is asked for changes, green is approved, blue is your own started or dismissed review, dashed is empty. Titles can be in Hebrew, so keep `dir="auto"` on them. Nothing may be cut off or covered from 50 to 200 percent zoom, also in the smallest window; `test/window.js` checks this.
