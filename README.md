# CRMatcher

A small Windows app that shows who is reviewing each open pull request of a GitHub project. Every pull request is a row: its name, its first reviewer and its second reviewer.

## Install

The installer will be on the [Releases page](https://github.com/HarelTalor/CRMatcher/releases) once the first version is published. After that, the app updates itself.

The installer is not signed, so Windows may warn about an unknown publisher.

## Use it

1. Click **Sign in with GitHub** and enter the code on the GitHub page that opens.
2. Pick a project. You only see projects whose owner added them to CRMatcher.

- Yellow is waiting for review, purple is waiting for fixes, red is asked for changes, and green is approved.
- **Take review** puts your name in an empty box, in blue. It is saved only on your computer, so teammates don't see it.
- Dark mode is at the top, and zoom is in the bottom corner.

## What it reads from GitHub

- Your name, username and profile picture
- Open pull requests and their reviewers, only in projects the owner added to CRMatcher

It can't change anything on GitHub. Your sign-in is kept on your computer, encrypted by Windows.

## Work on the app

The code is in `app`. [app/README.md](app/README.md) explains how to run, test and release it.
