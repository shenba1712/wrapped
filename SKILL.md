---
name: wrapped
description: Build a private "Wrapped" year-in-review from the runner's GitLab or GitHub, Jira, Confluence, Google Calendar and Claude Code activity. "wrapped" makes the runner's personal page, with a boarding pass to share, "wrapped nocode" a page from Jira, Confluence and Calendar only, for people who don't write code. Run only when the user asks.
---

# Wrapped

Uses only the access the runner already has: a token in their own shell, the Atlassian and Google Calendar connectors, local Claude Code session files. Never ask for a token in chat, and never print one. Publishes private pages only. Never shares them.

Tokens, set as environment variables:
- GitLab (gitlab.com or self-hosted): `GITLAB_TOKEN`, scope `read_api`.
- GitHub (github.com or Enterprise): `GITHUB_TOKEN`, fine-grained and read-only: contents, pull requests, actions, metadata. Public repos need no extra permission. Resource owner: pick the organization that holds the runner's work (it may need an org admin's approval). A fine-grained token reads the private repos of one owner only: work in other owners' private repos is not counted.
- The GitHub path is fixture-tested only, not yet run against real GitHub. If a GitHub run stops with a GitHub error, show the runner that error.

Not set: stop, and tell the runner how to set it in their shell and start again.

## Setup (mode 1)

Check `node --version` is 24 or newer. Missing or older: stop, and tell the runner to install Node 24 (for example with nvm).

Make a fresh private work folder outside this skill's folder (`mkdir -m 700`), never one from an older run: the scripts ignore its old raw files. Its data holds colleagues' names and comments, and the runner's prompts to agents. Run every script from it as `node <skill dir>/scripts/<name>.mjs`. Scripts read `config.json` there and write to `data/`.

1. Site and `me`. The site is GitLab or GitHub, from whichever token is set (both set: ask). Self-hosted GitLab or GitHub Enterprise: ask for its address (`site.url`). Then:
   - GitLab: `curl -s -H "PRIVATE-TOKEN: $GITLAB_TOKEN" <site url>/api/v4/user` gives `id`, `username`, `email` and `commit_email`; `.../user/emails` gives the rest. Commits count as the runner's only when their author email is in this list.
   - GitHub: `curl -s -H "Authorization: Bearer $GITHUB_TOKEN" <api>/user` gives `login` and `name`. `<api>` is `https://api.github.com`, or `<site url>/api/v3` on Enterprise.
2. Year: the current year unless the user names one. `until`: today, so data stops at the end of yesterday. Time zone: the user's own.

Optional config keys: `bots` (filled after the first fetch, see below), `names` (a display name per username, for example from Jira; without it pages use the name the site gives).

`config.json`:
```json
{"year": 2026, "until": "2026-12-12", "tz": "Europe/Berlin",
 "site": {"type": "gitlab", "url": "https://gitlab.com"},
 "me": {"username": "...", "id": 123, "first_name": "...", "emails": ["..."]},
 "bots": ["..."], "names": {"username": "Display Name"}}
```

`site.type` is `gitlab` or `github`. `site.url` is optional: leave it out on gitlab.com and github.com. On GitHub, `me` is `{"username": "<login>", "first_name": "..."}`: no `id`, no `emails`.

## Mode 1: personal page (`/wrapped`)

1. `node <skill dir>/scripts/fetch.mjs me`. It saves once, at the end. Items the token can't read are skipped and counted in one printed line ("Skipped N ..."): tell the runner that count in your summary. It also prints commit emails it can't match to the runner: on GitLab, emails on the runner's MRs that config.json lacks; on GitHub, emails on the runner's PRs that GitHub links to no account. Colleagues who pushed to those requests are in the list too. Show it and ask the runner which are theirs. On GitLab, add those to `emails`; on GitHub, the runner adds them to their GitHub account. Then fetch again.
2. Bots: list the top comment authors on the runner's MRs who are people's tools, not people (service accounts, CI users). Add them to `bots` in config (GitLab usernames with `_bot_` and GitHub logins ending in `[bot]` are skipped already).
3. Connector data. Hand each source to an agent (Sonnet, medium). A large tool result is saved to a file: parse it with a script. A small one comes back inline: write only the fields below, then check the counts with a script against the result's own totals.
   - Jira: JQL `assignee = currentUser() AND (resolved >= <year>-01-01 OR created >= <year>-01-01)`. Save `data/jira.json`: a list of `{key, summary, type, status, created, resolved, labels, priority}`.
   - Jira status categories: `listJiraStatuses` (mode `project`) for each project key in `jira.json`. Save `data/jira_status_categories.json`: `{"<status name>": "new" | "indeterminate" | "done"}`.
   - Jira status history: the same JQL with fields `["status", "changelog"]` returns each ticket's latest 20 history entries, saved to a file. For a ticket whose `changelog.total` is over 20, page `listJiraIssueChangelogs` from `startAt` 0 for the older entries. Save `data/jira_status_history.json`: `{"<KEY>": {"changes": [["<time>", "<from>", "<to>"]]}}`, status changes only, in time order. Then a fresh agent (Haiku, low) compares the saved history with the saved search result, ticket by ticket, and reports any difference. Fix every difference before going on.
   - Calendar: primary calendar, one agent per month of the window. Save `data/calendar/<YYYY-MM>.jsonl`, one event per line: `{id, summary, start, end, type, status, me, organizer_self, attendees, recurring, free, meet}` (`me` is the runner's response, or `organizer`, or `none`). Never copy descriptions, attendee emails or links.
   - Confluence: CQL `contributor = currentUser() AND lastmodified >= "<year>-01-01"`. Save `data/confluence.json`: `{type, title, modified, text}` (`text` only for the runner's own comments).
   - A source that is not connected: skip it and its sections.
4. `node <skill dir>/scripts/stats_me.mjs`, `stats_jira.mjs`, `scan_agents.mjs` and `stats_meetings_docs.mjs`. They write `stats_me.json`, `stats_jira.json`, `stats_agents.json` and `stats_meetings_docs.json`.
5. Write `page_data.json` in the work folder, from those files, and from what your own short scripts count in `data/` where a section says so. The top of the script in `templates/page.html` lists its keys and their shapes; a section whose key is missing is left out. Every value is plain text: the page escapes it. In `text`, put code in backticks. The page holds:
   - Four guesses for the reader, with no intro line: questions whose answers are real numbers further down. The reveal is one short sentence that says the answer and gives it a scale or a twist from the data ("You made 40 docs commits, one in every five."). Never say where on the page the answer is.
   - Title: "Wrapped <year>", not "GitLab Wrapped" or "GitHub Wrapped": the page covers every connected source.
   - Number strip: 8 numbers, 4 from the code site and one from each other connected source (agents, Jira, calendar, Confluence). A missing source gives its slot to the code site.
   - A persona from the strongest pattern. The year as one conventional commit message of at most 70 characters (the boarding pass shows it), in the hero under the persona.
   - How you work: 4, 6 or 8 cards on what is particular to how this runner works. There is no set list of topics: look through the stats files, and count in `data/mine.json` and `data/jira.json`, for what would surprise them about themselves. One page has a long commit streak, another MRs that come in threes, a Tuesday habit or a ticket that took six MRs. Keep a common measure (MR size, waiting time) only when the number says something about this runner. No ratios about a single repo.
   - A section intro says one or two things at most; a chart or card carries the rest.
   - Every card is a fact from the data or an inference drawn from those facts. Never ask the runner for page content, and never claim an aim or reason the data does not show.
   - MR size, when a card shows it: the median merged MR (explain it: the one in the middle when lined up by size) and the average, and one inference the numbers support, such as a few big MRs pulling the average up.
   - A big number always says what it counts: "3,702 jobs", never a bare "3,702".
   - A card's text explains its title and its number, nothing else. Name a term (median, Conventional Commits) and say what it means in plain words.
   - A card earns its place by adding something new. Never add a card to fill a row. Grids lay out 4, 6 or 8 cards evenly (6 sit 3 a row); guess-who decks are centred, so any count works.
   - Say what each number shows, and only that: no causes, habits or outcomes the data can't prove, no filler lines, no jokes at a colleague's expense.
   - Each fact once per page. Only the number strip and the guess reveals may share a number with a section; sections below don't restate the strip's numbers.
   - Number sections (Lines, CI, review voice, agents) keep their 2 to 4 strongest facts. A chart shows every bar of 1% or more and folds the rest into one "N others" bar, so the bars add up to the total.
   - Sections from the data sources sit together: the code site, then agents, then Jira, then calendar and Confluence. Random facts, people and the forecast come after them.
   - Review voice: read all of the runner's review comments (`reviewed[].actions` with `text` in `data/mine.json`) and find what makes them sound like this person: the words, openers, labels and habits they repeat. There is no set list of words.
   - You and your agents: the same for how the runner talks to agents, from the typed prompts in `data/prompts.json`: a pet phrase, a whole prompt typed again and again, a way to start or end. Find repeats with a script. There is no set list of words here either, so never count "why" or "thanks" just because other pages do.
   - In both, count what you found with a script, and quote only the runner's own short, harmless words: never a name, a secret or anything private.
   - A forecast for next year from the monthly rates of the busiest full months.
   - Random facts, useless but true, in one section of 8 cards: numbers set next to a real thing people know (a building, a book, a film), oddities only the data would notice (a longest name), and good deeds the data shows (a fast review for someone else, a bug caught in a review). Name each constant next to the number it turns into a picture. No projections ("you would finish X by year Y") and no rates over an assumed working day.
   - Your people: 4 cards, one colleague each (fewer when fewer stand out). Go looking for what made each person special in the runner's year. There is no fixed list of categories: one page finds who approved the first MR of the year, another who turned up in every month, stood by the biggest MR, answered within minutes or sent the only rocket. Start from `review_of_mine`, `reviews_done.authors_reviewed` and `emoji_received`, then dig in `data/mine.json` with a short script of your own: `authored[].activity` holds who commented or approved and when, for each MR, and `reviewed[]` whose MRs the runner reviewed. Leave out bots, and count every number with the script. The people who did the most for the runner's MRs come first; a one-off story fills a card after them. Each card finds a different kind of thing.
     - The big line is a fun title you make up for that person, then their name, then the fact with its number and a playful line. Like "Review soulmate", Robin: "Reviewed 12 of your MRs, and you reviewed 9 of theirs. Nobody traded more reviews with you." The example shows the tone; it is not a card every page needs.
     - A title is a character or a role in a story, never the statistic with a hat on ("Most loyal reviewer", "Chief commenter").
     - Jovial and warm: each card is a compliment the colleague would laugh at and show around. Never tease them, and never hint at slowness, pickiness, mistakes, too many words or working hours. If the line needs a joke, it is on the runner.
   - Every sentence complete on its own.
   - Page copy never reassures the reader (what is safe, private or left out). Say something warm or playful instead.
   - Review counts and the runner's first-response times (`reviews_done`, `months.*.reviews_done`, their medians) include MRs opened by bots, such as version updates. Never call those MRs other people's or colleagues', or the reviews "for others": say "MRs you reviewed" or "MRs you were asked to review". The number strip label and the first review count in the journal say "bot updates included".
   - Journal:
     - One page per month in `months` (`stats_me.json`), with `by_month` from `stats_agents.json`, in the first person. Copy the layout and tone of `templates/journal.html`, never its numbers or sentences. Its sentence frames are placeholders too: write each entry fresh, never "N failed pipelines on the MRs I opened", "N commits over M active days", "Busiest day: ...", "First MRs this year in ..." or "N reviews done".
     - Each page: the month and its dates, a headline naming what was built, then what was built as one bullet per thing (from MR titles; kind, with one friendly twist based on a real fact), then 2 or 3 entries with every count in square brackets, `[12 commits]`, which the page highlights, and one note. A stamp when a milestone in `commits.milestones` falls in the month.
     - A quiet month (fewer than 10 commits, no MR opened or merged) shares a page with a neighbour.
     - Other sources by month: `jira.by_month` (tickets created and resolved), `calendar.by_month` (meetings and their hours) and `confluence.by_month` (the runner's comments; a page's date is its latest edit by anyone, so pages have none). One of them becomes an entry only in a month where it says something: that source's busiest or quietest month of the year, or a clear jump from the month before. At most one such entry a page; most pages have none.
     - A review time says whose response it is: the runner answering MRs they review, or reviewers answering the runner.
     - Note kinds: Win (something shipped, or a high point of the year), Good deed (something done for others: reviews, a fast answer, docs, a fix in someone else's repo), Wish (an over-the-top wish that the month's numbers would earn anyone), Guess (a cheeky prediction) and Struggle (a hard moment).
     - Notes are the fun part of the page. Each takes a real number or fact from its month and runs with it: a Wish goes outrageous, a Win celebrates with a wink, a Guess is cheeky, a Good deed brags a little. Funny beats tidy. A number restated in a full sentence is an entry, not a note. The exaggeration is the joke; every plain claim in it is true: a "most", "fastest" or "lightest" holds against every month on the page, a guess is not already false in the data, and a note never adds a fact the data lacks (who merged, who asked).
     - Mix them, so the journal reads as a good year: with 4 pages or more, Win, Good deed and Wish each appear at least once. No kind on more than a third of the pages, rounded up. At most one Struggle for every 6 pages, never in neighbouring months. Failed pipelines appear in at most one note.
     - A note is kind and about the runner only: the joke is on the runner's own year, never on a colleague or the company. It rests on a number or a fact from its month, shown once: in an entry or in the note. Never advice or a verdict ("keep it that way", "slice it earlier", "a slow start is fine").
     - `months.*.active_days` counts days with any activity on the code site, not days with commits.
     - The journal never shows late-night or weekend counts.
   - Boarding pass text, for step 6: the persona and the year commit, as on the page. Any number in them comes from a stats file. Only the runner's own work and tools: no colleague names or usernames, no ticket keys, no repo, project, MR, meeting or document names. The card is shared outside.
6. Boarding pass:
   1. Write `share_text.json` in the work folder: `{"persona": "...", "title": "<year commit, no internal names>"}`.
   2. `node <skill dir>/scripts/make_share.mjs`. It checks the text, then fills `templates/share.html` (the boarding pass) from the stats files into `share/pass.html`, a section for the page.
   3. A rejection lists every problem at once. Show it to the runner, fix the text and run again.
7. `node <skill dir>/scripts/build_page.mjs` writes `out/index.html`: the page, with the boarding pass right after the number strip and a line at the end that links back to it. Run the checks under "All modes", then publish it with the `downloads` capability: Save and share needs it.

## Mode 2: no-code page (`/wrapped nocode`)

For product managers, designers, architects and leaders. No GitLab or GitHub and no token: only the Atlassian and Google Calendar connectors.

1. In a fresh private work folder, made as in Setup, fetch as in Mode 1 step 3, with Jira widened to the runner's work: JQL `(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= <year>-01-01` (Jira makes commenters watchers).
2. Count:
   - With Node 24+: a `config.json` with `year`, `until` and `tz` only, then `node <skill dir>/scripts/stats_jira.mjs` and `stats_meetings_docs.mjs`. They need no code site data.
   - Without Node: count in the conversation. Count each number twice, two different ways (for example, the total from the list, then the sum of the per-month counts). They must match before a number goes on the page.
3. Sections: the person's week (meeting hours per weekday), their tickets start to finish (cycle time, time in review, moves backwards), their writing (Confluence pages, whiteboards, comments), and a few numbers in other units.
4. In your summary to the runner (not on the page): what each source counted, and what was left out.

## All modes

- Every number on a page comes from a stats file, from a data file where a story needs a detail (a date, a title), or from a script that counts it in a data file.
- Before publishing, a fresh agent (Opus, high) that did not write the page checks every sentence and number against the stats and data files, and lists what is wrong, unsupported or repeated. Fix all of it.
- Short sentences, simple words. Split a sentence that strings several facts together; keep one that reads as one thought, even if it runs a little long. Never chop text just to cut words.
- No intro line that only says what a section shows. A line under a heading carries a fact, or is left out.
- No page has counting notes under a chart or card (what is counted or left out, how a number was made). Those stay in the numbers file. Constants that turn a number into a picture stay next to it.
- Pages use the site's words: MR and GitLab, or PR and GitHub. Readers know what it is: no need to spell it out. Where this file says MR, read PR on GitHub.
- No page has a footer. What the numbers leave out goes in your summary to the runner: repos the token can't read, items a run skipped. On GitHub also: approval resets show only in repos that dismiss stale approvals, review requests come from PR timelines, and private repos of other owners than the token's resource owner are not counted.
- The page never says who or what wrote it.
- Personal calendar events (out of office, family, "free" blocks) never appear, not even as a count.
- No energy, CO2 or water figures (for AI or CI): there is no reliable constant to base them on.
- Look: pages use the look of `templates/page.html`: Inter, orange `#fc6d26` as the main colour, with plum `#2b1a4a`, amber `#fca326` and pale cream, amber and lilac surfaces. Never draw a logo by hand.
- Ideas from other wrapped tools: take the idea, never the look or the wording.
- Check the page at 360, 700, 820, 1024 and 1280 px: no text cut off, no half-empty card row, no script errors. After publishing, open the published page and check it again.
- Sharing a page with colleagues' names needs each named person's yes first.
- If a step can't be done (both tokens set), stop and ask. Don't guess.
