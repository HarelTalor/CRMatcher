# CRMatcher

A small Windows app that shows who is reviewing each open pull request of a GitHub project. Every pull request is a row: its name, its first reviewer and its second reviewer.

## Install

Download the installer (the file that ends in `.exe`) from the [latest release](https://github.com/HarelTalor/CRMatcher/releases/latest). After that, the app updates itself.

The installer is not signed, so Windows may warn about an unknown publisher.

## Use it

1. Click **Sign in with GitHub** and enter the code on the GitHub page that opens.
2. Pick a project. You only see projects whose owner added them to CRMatcher.

- Yellow is waiting for review, purple is waiting for fixes, red is asked for changes, and green is approved.
- **Take review** adds you as a reviewer on GitHub, so your team sees it. **Release** takes you off again.
- **Junior or senior**: a team leader opens **Team** at the top, picks a level for each person and clicks **Save**. Then the second review is only for seniors, and the first is for everyone. Team leaders are always senior. Until someone saves levels, everyone can take both.
- **Notifications**: after you sign in, the app asks once if you want them. You hear about new pull requests, review requests, and your own pull requests (who takes or releases the review, and what they say), but never about what you did yourself. Pick a **Sound** there too: Windows' own, a funny one, or your own file. CRMatcher then keeps running near the clock when you close the window, and starts with Windows. Change it any time under **Notifications** at the top. There you also see when the last check was, and can send a test notification.
- **Team leader or developer**: whoever is admin of a project on GitHub is its team leader in the app, and can hear about everything in it.
- Dark mode is at the top, and zoom is in the bottom corner.

## What it reads from GitHub

- Your name, username, profile picture and role
- Pull requests, their reviews and who changed them, the people in the project, and the team file (who is junior or senior), only in projects the owner added to CRMatcher

## What it changes on GitHub

Two things:

- **Take review** adds you as a reviewer, and **Release** takes you off again. GitHub's permission for this also covers editing and commenting on pull requests, but CRMatcher doesn't do that.
- When a team leader clicks **Save** under **Team**, it writes the file `crmatcher-database/team.json` in the project. Everyone who can see the project can see this file. CRMatcher cannot change any other file.

Your sign-in is kept on your computer, encrypted by Windows.

## Work on the app

The code is in `app`. [app/README.md](app/README.md) explains how to run, test and release it.
