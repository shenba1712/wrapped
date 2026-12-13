# GitLab and GitHub rework: rulings and deferred minors

Decisions made while building the plan `2026-12-13-gitlab-and-github.md`, in the order they were made.
"If wrong" is what it costs if the decision turns out to be wrong.

## Rulings

| # | Ruling | If wrong |
|---|---|---|
| 1 | Task 1 rebuilt the GitLab paging helpers on the new `request()` and kept them in `common.mjs` until Task 4 moved them into `sites/gitlab.mjs`. This kept the old fetch scripts working in between. | One small move. |
| 2 | GitLab-only helpers (own emails, own commits, MR size, time window) moved into `sites/gitlab.mjs`, not deleted. | A later move. |
| 3 | GitHub test fixtures are built from GitHub's documented schema, because no token existed. A live run should replace them with a trimmed real answer. | Fixtures differ from real answers. Only a live run finds it. |
| 4 | The "refuses http" test runs in a child process, because the site config fails at import. | None. |
| 5 | Retries (429 and 5xx) stop after 4 tries. Rate-limit waits have no cap and are never treated as "denied". Redirects are not followed. Waits over 60 s print one line. | A stuck run waits for a reset instead of failing fast. |
| 6 | The test command is `node --test test/*.test.mjs`. Node 24 rejects a bare directory. | None. |
| 7 | The shared state word is `open`, not GitLab's `opened`. It changes 3 words in `stats_me.json` (MR titles, a writing aid no page shows). | One word in a stats file. |
| 8 | The shape gets `repo_path` (full path). Distinct-repo counts use it, so two repos with the same short name stay separate. | One extra field. |
| 9 | `patch: null` means the site shows no diff because it is too large. Binary or empty files get `''`. On GitHub: no patch and 0 changed lines is binary. | The "too large" count is off by binary files on GitHub. |
| 10 | A deleted user (null author) becomes `ghost` on GitLab too, the same as on GitHub. | None. |
| 11 | `stats_jira` survives an empty `jira.json`, because people without Jira are now target users. | A few extra lines. |
| 12 | The spec now pins the shape rules both adapters keep: comment text is always a string, deleted users are `ghost`, `merged` is set exactly when the state is merged, and diffs cover only your own commits. | None. The tests enforce them. |
| 13 | Removed lines that start with `---` are counted. GitLab per-file diffs have no file header, so such a line is real content. The old team fetch undercounted 20 MRs by 1 to 82 lines. No stat moved. | Team "removed lines" slightly high. |
| 14 | Task 4's re-review was folded into the overengineering audit, which read the same code. | A break found one step later. |
| 15 | GitHub's GraphQL cost self-reading was cut. The HTTP core already waits on rate limits. GitHub runs 2 requests at a time. | A team run waits on a limit instead of slowing down early. |
| 16 | The extra diff filter (`toDiffs`) was removed. The guard is tested where it acts: the fetch never asks for other people's diffs. | No second safety net if the fetch filter widens later. |
| 17 | The push `count` field was dropped from the shape. Nothing read it, and GitHub would have to fake it. | A page detail lost. |
| 18 | GitHub bots are written as `login[bot]`, and the bot check accepts the `[bot]` suffix. | Bots counted as reviewers on GitHub. |
| 19 | Each GitHub inline review comment counts as one comment, the same as a GitLab diff note. A review body counts only when it is not empty. | GitHub comment counts differ from what people expect. |
| 20 | A GitHub PR the token may not see (for example an org with single sign-on) is skipped and counted under "Skipped N". Any other error stops the run. | A skipped PR the runner expected. |
| 21 | The share card now says MR or PR and draws `!` or `#` for the site. | None. |
| 22 | No live GitHub run was made (you skipped it). SKILL.md and the spec say "fixture-tested only". Page sizes stay as they are until a live run shows a timeout. | The first real GitHub runner may hit a stop on busy PRs. |
| 23 | A GitHub PR where only part is denied (for example CI data) is dropped whole and counted. The right permission is unknown without a live run. | PRs skipped when only their CI data was denied. |
| 24 | The three overlapping GitHub "reviewed" searches stay until a live run measures their cost. | Extra requests on the GitHub reviewed fetch. |

## Deferred minors

1. One task report says 22/22 in one place and 23/23 in another. Report text only.
2. The edge-data stats test checks that the scripts exit 0. It does not check the values for a ghost author or ghost activity. The adapter tests pin those.
3. The GitLab `fetchTeam` has no test for the skipped count. The same code is tested through `fetchMine` and the GitHub `fetchTeam`.
4. The error for a non-https site url shows the url as typed. It is the runner's own config, shown in their own terminal.

## Open until a live GitHub run

- Check the query fields against a real answer, and replace the fixtures with a trimmed real one.
- Measure the GraphQL points used, the overlap of the reviewed searches, and any query timeouts.
- Check which token permission gives CI data, and watch the "Skipped N" line.
