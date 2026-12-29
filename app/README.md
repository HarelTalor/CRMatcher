# CRMatcher for Windows

The same board as `../index.html`, as an app with a **Sign in with GitHub** button and automatic updates.

## Set up the GitHub App (once)

On GitHub, open **Settings > Developer settings > GitHub Apps** and open or create the app:

1. **Enable Device Flow**: on. Without it nobody can sign in.
2. **Expire user authorization tokens**: on.
3. **Webhook > Active**: off.
4. **Repository permissions > Pull requests**: Read-only. GitHub adds **Metadata: Read-only** by itself. Nothing else.
5. **Where can this GitHub App be installed?**: **Any account** if the projects belong to an organization or to someone else, otherwise **Only on this account**.

Then fill in `src/config.js`. Both values are public:

- `GITHUB_CLIENT_ID`: the Client ID.
- `GITHUB_APP_SLUG`: the last part of the app's public link, `https://github.com/apps/...`.

The app needs no client secret and no private key. Do not create them for it.

Last, install the GitHub App on the projects it may read (**Install App** on the same page, or **Add projects on GitHub** inside CRMatcher).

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

5. Open the repository's **Releases** page, check the draft and click **Publish release**. Installed apps find it when they open, or within four hours.

`latest.yml`, the `.exe` and the `.blockmap` must all stay in the release. The updater needs them.

## Good to know

- **The installer is not signed**, so Windows shows an "unknown publisher" warning. The updater checks that a download matches `latest.yml`, but anyone who can publish releases in the repository can send an update to everyone. Keep that to people you trust, with two-step login.
- **Signed update lists** (`updateManifestPublicKey`) exist only in the test versions of electron-builder 27. Version 26, which this app uses, does not have them.
- **If the repository becomes private, updates stop**, because the app downloads them without a login.
- **What it reads**: your name, username and picture (`/user`), the projects the GitHub App is installed on, their open pull requests, and the reviews of those. Raw answers are never saved. If this changes, change the box on the sign-in screen too.
- **Sign-in** is kept in `%APPDATA%\CRMatcher\sign-in.bin`, encrypted by Windows for that user. Signing out deletes it. To also cancel it on GitHub, use **Settings > Applications > Authorized GitHub Apps**.

## Files

- `src/config.js`: the two GitHub values
- `src/main.js`, `src/app.js`: start, the window and the calls the page may make
- `src/github.js`: sign-in, token renewal and reading (GET only)
- `src/token-store.js`: the encrypted sign-in file
- `src/updates.js`: update checks
- `src/zoom.js`: the zoom steps and the remembered zoom
- `src/preload.js`: the only bridge between the page and the rest
- `src/ui/`: the page. Its style and row code are copies from `../index.html`, so change both.
- `tools/work.mjs`: the commands above
