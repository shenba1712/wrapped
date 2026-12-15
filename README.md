# Wrapped

A skill that builds a private "Wrapped" year in review from your own work.
It reads GitLab or GitHub, Jira, Confluence, Google Calendar and local Claude Code sessions, then makes one of two pages:

- **Personal page** (`/wrapped`): your year in numbers, a monthly journal, fun facts, a forecast, and a boarding pass you
  can copy or save to share.
- **No-code page** (`/wrapped nocode`): from Jira, Confluence and the calendar only, for people who don't write code.

Pages are published private to you. Sharing is up to you.

## Install

Needs Node 24. The personal page also needs one token in your shell:

- GitLab (gitlab.com or self-hosted): `GITLAB_TOKEN`, scope `read_api`.
- GitHub (github.com or Enterprise): `GITHUB_TOKEN`, fine-grained and read-only. `SKILL.md` lists the permissions.

The Atlassian and Google Calendar connectors: the personal page leaves out the sections of any that is not connected,
and the no-code page needs them (it uses no token).

Copy or symlink this folder into your skills folder:

    ln -s "$(pwd)" ~/.claude/skills/wrapped

Then run `/wrapped` in Claude Code. The full procedure is in `SKILL.md`.

The GitHub path is tested against fixtures only, not yet run on real GitHub.

## Develop

The scripts are plain Node, no packages. Run the tests from `scripts`:

    node --test test/*.test.mjs

`templates/page.html` is the personal page; the top of its script lists the data it reads. `scripts/build_page.mjs` fills it.
Each site has an adapter in `scripts/sites/` that turns its answers into one shared shape, so the stats scripts work for both.
