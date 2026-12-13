---
name: wrapped
description: Build a private "Wrapped" year-in-review from the runner's GitLab or GitHub, Jira, Confluence, Google Calendar and Claude Code activity. "wrapped" makes the runner's personal page and a share card, "wrapped team" a page for the teams they worked in this year, "wrapped nocode" a page from Jira, Confluence and Calendar only, for people who don't write code. Run only when the user asks.
---

# Wrapped (spike, not reviewed)

Uses only the access the runner already has: a token in their own shell, the Atlassian and Google Calendar connectors, local Claude Code session files. Never ask for a token in chat, and never print one. Publishes private pages only. Never shares them.

Tokens, set as environment variables:
- GitLab (gitlab.com or self-hosted): `GITLAB_TOKEN`, scope `read_api`.
- GitHub (github.com or Enterprise): `GITHUB_TOKEN`, fine-grained and read-only: contents, pull requests, actions, metadata. Public repos need no extra permission. Resource owner: pick the organization that holds the runner's work (it may need an org admin's approval). A fine-grained token reads the private repos of one owner only: work in other owners' private repos is not counted.
- The GitHub path is fixture-tested only, not yet run against real GitHub. If a GitHub run stops with a GitHub error, show the runner that error.

Not set: stop, and tell the runner how to set it in their shell and start again.

## Setup (modes 1 and 2)

Check `node --version` is 24 or newer. Missing or older: stop, and tell the runner to install Node 24 (for example with nvm).

Make a fresh private work folder outside this skill's folder (`mkdir -m 700`), never one from an older run: the scripts ignore its old raw files. Its data holds colleagues' names and comments. Run every script from it as `node <skill dir>/scripts/<name>.mjs`. Scripts read `config.json` there and write to `data/`.

1. Site and `me`. The site is GitLab or GitHub, from whichever token is set (both set: ask). Self-hosted GitLab or GitHub Enterprise: ask for its address (`site.url`). Then:
   - GitLab: `curl -s -H "PRIVATE-TOKEN: $GITLAB_TOKEN" <site url>/api/v4/user` gives `id`, `username`, `email` and `commit_email`; `.../user/emails` gives the rest. Commits count as the runner's only when their author email is in this list.
   - GitHub: `curl -s -H "Authorization: Bearer $GITHUB_TOKEN" <api>/user` gives `login` and `name`. `<api>` is `https://api.github.com`, or `<site url>/api/v3` on Enterprise.
2. Year: the current year unless the user names one. `until`: today, so data stops at the end of yesterday. Time zone: the user's own.
3. Teams, from Jira sprints:
   1. JQL `assignee = currentUser() AND sprint is not EMPTY AND updated >= <year>-01-01`, field `Sprint`. Group the tickets by each sprint's board.
   2. Per board: `listJiraBoardSprints` (state all). Keep sprints whose `originBoardId` is this board and that ran in the year. Match on the board ID, never the sprint name: names vary, and boards list other boards' sprints.
   3. Members: JQL `sprint in (<those ids>) AND assignee is not EMPTY`. A member has 3+ tickets. Page through every result; delegate the counting to a cheap agent when the list is long.
   4. Team label: the sprint name before "Sprint" ("<Label> Sprint 12" gives <Label>). Jira projects: the project keys of the board's tickets.
   5. Usernames on the site. GitLab: if the runner names a group, search its members first (`groups/<group>/members/all?query=<name>`), then `users?search=<name>`. GitHub: `search/users?q=<name>+in:fullname`. Accept one match only. Several or none: ask.
   6. Home team: the board of the runner's latest sprint. For anyone in two teams, set `home_by_username`.
   7. `names`: each member's Jira display name, keyed by username. Pages use these.
4. Show the result and ask once: "Found these teams from your sprints: (list with boards, sprint range, members). Remove or add any? Add a team by its Jira project key. What is each team's full name?" The full name goes in `name`. List names that matched no account on the site. No sprints at all: ask which team.

Optional config keys: `mr_size_band` (the MR size the runner aims for, default `[150, 400]`), `bots` (filled after the first fetch, see below).

`config.json`:
```json
{"year": 2026, "until": "2026-12-12", "tz": "Europe/Berlin",
 "site": {"type": "gitlab", "url": "https://gitlab.com"},
 "me": {"username": "...", "id": 123, "first_name": "...", "emails": ["..."]},
 "bots": ["..."], "mr_size_band": [150, 400],
 "teams": [{"id": "<team id>", "label": "<label>", "name": "<team name>", "board": 123, "projects": ["<KEY>"], "members": ["username"]}],
 "home_by_username": {"username": "<team id>"},
 "names": {"username": "Jira Display Name"}}
```

`site.type` is `gitlab` or `github`. `site.url` is optional: leave it out on gitlab.com and github.com. On GitHub, `me` is `{"username": "<login>", "first_name": "..."}`: no `id`, no `emails`.

## Mode 1: personal page (`/wrapped`)

1. `node <skill dir>/scripts/fetch.mjs me`. It saves once, at the end. Items the token can't read are skipped and counted in one printed line ("Skipped N ..."): keep that line for the footer.
2. Bots: list the top comment authors on the runner's MRs who are people's tools, not people (service accounts, CI users). Add them to `bots` in config (GitLab usernames with `_bot_` and GitHub logins ending in `[bot]` are skipped already).
3. Connector data. Hand each source to an agent (Sonnet, medium). A large tool result is saved to a file: parse it with a script. A small one comes back inline: write only the fields below, then check the counts with a script against the result's own totals.
   - Jira: JQL `assignee = currentUser() AND (resolved >= <year>-01-01 OR created >= <year>-01-01)`. Save `data/jira.json`: a list of `{key, summary, type, status, created, resolved, labels, priority}`.
   - Jira status categories: `listJiraStatuses` (mode `project`) for each project key in `jira.json`. Save `data/jira_status_categories.json`: `{"<status name>": "new" | "indeterminate" | "done"}`.
   - Jira status history: the same JQL with fields `["status", "changelog"]` returns each ticket's latest 20 history entries, saved to a file. For a ticket whose `changelog.total` is over 20, page `listJiraIssueChangelogs` from `startAt` 0 for the older entries. Save `data/jira_status_history.json`: `{"<KEY>": {"changes": [["<time>", "<from>", "<to>"]]}}`, status changes only, in time order. Then a fresh agent (Haiku, low) compares the saved history with the saved search result, ticket by ticket, and reports any difference. Fix every difference before going on.
   - Calendar: primary calendar, one agent per month of the window. Save `data/calendar/<YYYY-MM>.jsonl`, one event per line: `{id, summary, start, end, type, status, me, organizer_self, attendees, recurring, free, meet}` (`me` is the runner's response, or `organizer`, or `none`). Never copy descriptions, attendee emails or links.
   - Confluence: CQL `contributor = currentUser() AND lastmodified >= "<year>-01-01"`. Save `data/confluence.json`: `{type, title, modified, text}` (`text` only for the runner's own comments).
   - A source that is not connected: skip it and its sections.
4. `node <skill dir>/scripts/stats_me.mjs`, `stats_jira.mjs`, `scan_agents.mjs` and `stats_meetings_docs.mjs`. They write `stats_me.json`, `stats_jira.json`, `stats_agents.json` and `stats_meetings_docs.json`.
5. Write, from those files only:
   - A persona from the strongest pattern. The year as one conventional commit message.
   - Four guesses before the reveal: questions whose answers are real numbers further down. The reveal names the section, not the number again.
   - Card grids hold a multiple of 4 cards, so no row is half full at 1, 2 or 4 columns. Guess-who decks are centred, so any count works.
   - The date range of each source, where its numbers start.
   - 4 chapters in two tones. Kind: what they built and why it mattered. Roast: one friendly joke per chapter, based on a real fact.
   - Say what each number shows, and only that: no causes, habits or outcomes the data can't prove, no filler lines, no jokes about colleagues.
   - Each fact once per page.
   - Review voice, from reading all of the runner's comments.
   - A forecast for next year from the monthly rates of the busiest full months.
   - Random facts, useless but true: numbers turned into things people can picture. Name every constant used in the footer.
   - Good deeds: only ones the data shows (fast reviews for others, a problem caught in a design comment).
   - Every sentence complete on its own.
6. If Mode 2 has published a team page, link to it at the runner's home team (`#<team id>`).
7. Share card: `node <skill dir>/scripts/make_share.mjs "<persona>" "<year commit, no internal names>"`. It fills `templates/share.html` from the stats files into `share/index.html`. Publish it as its own private page.

## Mode 2: team page (`/wrapped team`)

1. `node <skill dir>/scripts/fetch.mjs team`. Same saving and "Skipped N" rules as Mode 1 step 1. Bots: as in Mode 1 step 2, from the team's review comments. Then `node <skill dir>/scripts/stats_team.mjs` (writes `stats_team.json`).
2. Data written into a page's `<script>` as JSON: escape every `<` as `\u003c`, so no MR title can end the script.
3. One section per team. Each MR counts for the team of the Jira ticket in its title or branch; with no ticket, for the author's home team.
4. The comparison section only when there are 2 or more teams.
5. Write for nobody in particular: names, never "you". Awards and guess-who cards only, no ranking by MR count. Guess-who needs 10+ MRs. Button labels unique (add a last initial when first names repeat).
6. Footer: whose token built it, and the people left out and why. Plus the limits under All modes.

## Mode 3: no-code page (`/wrapped nocode`)

For product managers, designers, architects and leaders. No GitLab or GitHub and no token: only the Atlassian and Google Calendar connectors.

1. Fetch as in Mode 1 step 3, with Jira widened to the runner's work: JQL `(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= <year>-01-01` (Jira makes commenters watchers).
2. Count:
   - With Node 24+: a `config.json` with `year`, `until` and `tz` only, then `node <skill dir>/scripts/stats_jira.mjs` and `stats_meetings_docs.mjs`. They need no code site data.
   - Without Node: count in the conversation. Count each number twice, two different ways (for example, the total from the list, then the sum of the per-month counts). They must match before a number goes on the page.
3. Sections: the person's week (meeting hours per weekday), their tickets start to finish (cycle time, time in review, moves backwards), their writing (Confluence pages, whiteboards, comments), and a few numbers in other units.
4. Footer: what each source counted, and what was left out.

## All modes

- Every number on a page comes from a stats file, or from a data file where a story needs a detail (a date, a title).
- Before publishing, a fresh agent (Opus, high) that did not write the page checks every sentence and number against the stats and data files, and lists what is wrong, unsupported or repeated. Fix all of it.
- Pages use the site's words: merge request (MR) and GitLab, or pull request (PR) and GitHub. Where this file says MR, read PR on GitHub.
- Footer of the personal and team pages: what the numbers leave out. Only repos the token can read. Items a run skipped ("Skipped N"). On GitHub also: approval resets show only in repos that dismiss stale approvals, review requests come from PR timelines, and private repos of other owners than the token's resource owner are not counted.
- The page never says who or what wrote it.
- Personal calendar events (out of office, family, "free" blocks) never appear, not even as a count.
- No energy, CO2 or water figures (for AI or CI): there is no reliable constant to base them on.
- Ideas from other wrapped tools: take the idea, never the look or the wording.
- Check the page at 360, 700, 820, 1024 and 1280 px: no text cut off, no half-empty card row, no script errors. After publishing, open the published page and check it again.
- Sharing a page with colleagues' names needs each named person's yes first.
- If a step can't be done (no sprints, an ambiguous name), stop and ask. Don't guess.
