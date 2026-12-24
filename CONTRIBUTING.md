**English** · [简体中文](CONTRIBUTING.zh-CN.md) · [Wilco](README.md)

# Contributing to Wilco

Start with something you wish Wilco understood. A short example of a dictation error, a regression test, or a clearer setup step can each make a useful contribution.

## Report a problem

Include your Wilco version, Windows version, speech recognition model, and text model. For audio issues, mention whether **只听我说** (Listen only to me) was enabled. Use fictional names, files, and paths. List the phrases and pauses in order, what appeared on screen, and what you expected.

For example, say “周五下午三点开会” (meet at 3 p.m. on Friday), then “改成四点” (change it to 4), and finally “好，就这样” (finish). The recording should show one meeting at 4 p.m. If both times appear, tell us where you saw the duplicate. Was it in the live transcript, the saved draft, or the instructions sent to Codex?

Remove credentials, recordings, work documents, and personal details before sharing a report. For issues involving exposed credentials or private data, use a private channel provided by the maintainers.

## Submit a change

1. Create a branch from `main`. Read the [architecture overview](docs/architecture.md) to identify the relevant part of the recording, editing, task, or execution flow.
2. Run `npm ci` and `npm test`. If a short utterance reproduces a regression, add a case under `tests/core`. Use local fixtures for test services.
3. For native Windows or packaging changes, follow the [build guide](docs/build.md), then run `npm run pack` and `npm run verify`. For interaction changes, include the steps you tried and what you verified.
4. Describe what users will notice, how to reproduce the issue, and the test results in the pull request. For a new dependency or model, include its source, license, download size, and how it affects local processing or data sent to external services.

Review the staged changes before committing. Code contributions are provided under the project’s [Apache-2.0 license](LICENSE).

## Keep language editions in sync

When editing documentation, update the English page and its `*.zh-CN.md` counterpart in the same directory. Keep the language links at the top of each page. Match commands, filenames, and visible button labels to the current release.
