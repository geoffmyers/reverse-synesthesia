# Contributing to Reverse Synesthesia

Thanks for taking an interest. This project is developed inside a private
mono repo and published here, which shapes a couple of the rules below —
please read the last section before opening a PR.

## Getting set up

**Stack:** static HTML, CSS and JavaScript (ES modules), with no build step and no
runtime dependencies. The checks need Node.js 22.

```bash
git clone https://github.com/geoffmyers/reverse-synesthesia.git
cd reverse-synesthesia
python3 -m http.server 8137
```

Then open <http://localhost:8137>. Any static file server works.

## Checks

<!-- CHECKS:START -->
Every push and pull request runs these checks in GitHub Actions
([`.github/workflows/checks.yml`](.github/workflows/checks.yml)), and every release has passed them.
To run one yourself, use the same commands from the directory shown.

**site** (Node.js 22, from the repository root):

Every local file a page refers to exists, every script (inline or not) parses, and the Worker configuration deploys in a dry run with `npx wrangler@4 deploy --dry-run`; the script is in the workflow.

**engine tests** (Node.js 22, from the repository root):

```bash
npm test
```

**browser smoke test** (Node.js 26 with Playwright 1.66's Chromium, under a virtual display, from the repository root):

```bash
npm ci
npm run smoke
```

<!-- CHECKS:END -->

The smoke test needs a Chromium that matches Playwright. If you don't have one, run
`npm ci` and then `npx playwright-core install chromium`.

Before pushing, also open the page, try it with a real camera and listen. No check
can tell you whether it sounds right.

## Before you open a pull request

- Keep the change focused. One concern per PR is much easier to review.
- Match the surrounding style rather than introducing a new one. There is no
  separate style guide; the existing code is the guide.
- Keep scales, mappings and defaults in `config.json`, not in the code.
- Keep `engine.js` free of browser APIs, and add a test for any change to it.
- Keep the site free of dependencies and of a build step.
- Update the README if you change behaviour a user can see.
- Explain **why** in the commit message, not just what. The diff already says
  what changed.

## Reporting a bug

Open an issue with what you did, what you expected, and what happened instead.
The browser, its version and the device help more than anything else, along with
the mode, any settings you changed and whether the test pattern shows it too.

## Security

Please do **not** open a public issue for a security problem. Report it
privately through GitHub's *Report a vulnerability* button on the Security tab.

## How this repo is published

This project lives in a private mono repo. Each publish adds **one commit** on
top of the history here, so the history grows with every release, but one
commit here can stand for many upstream changes. As a result, pull requests
are reviewed here and applied upstream, then arrive back in the next published
commit, which credits your authorship in its message. The pull request is
closed with a link to that commit rather than merged, because the next publish
is built from the upstream tree and would undo a change made only here.

## Licence

By contributing you agree that your contribution is licensed under the same
terms as this project — see [LICENSE.md](LICENSE.md).
