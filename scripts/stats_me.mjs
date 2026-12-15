// Personal stats from data/ into stats_me.json. Every number on the personal page comes from here.
import { existsSync } from 'node:fs';
import { basename, extname } from 'node:path';
import {
  ME, LOCKFILES, LANGUAGE_BY_EXT, load, loc, inWindow, isBot, isReview, median, mean, fail,
  countLines, ownCommits, Counter, tally, rank, byKey, compare, compareTuples, maxTuple, earliest, latest, round, sum,
  count, pct, daysBetween, hoursBetween, displayName, writeStats,
} from './common.mjs';

const mineData = load('mine');
const authored = mineData.authored.filter(change => inWindow(change.created));
const changeById = new Map(authored.map(change => [change.id, change]));
const diffsBySha = mineData.diffs;
const activityTimes = mineData.activity_times.filter(inWindow).map(loc);
const jira = existsSync('data/jira.json') ? load('jira') : [];
const stats = {};

// Commits: the runner's own, once each, merges left out
const commits = ownCommits(authored);
const committedAt = new Map([...commits].map(([sha, [commit]]) => [sha, loc(commit.at)]));
const commitTimes = [...committedAt.values()];
const commitType = title => title.split('(')[0].split(':')[0].trim().toLowerCase();
const CONVENTIONAL = new Set(['feat', 'fix', 'docs', 'test', 'chore', 'refactor', 'ci', 'build', 'perf', 'style',
  'revert']);
const commitList = [...commits.values()].map(([commit]) => commit);
const nightCommits = [...commits].filter(([sha]) => committedAt.get(sha).hour >= 22 || committedAt.get(sha).hour < 6)
  .map(([, [commit]]) => commit);
stats.commits = {
  total: commits.size,
  by_hour: byKey(tally(commitTimes, time => time.hour)),
  by_weekday: rank(tally(commitTimes, time => time.dayShort)),
  by_month: byKey(tally(commitTimes, time => time.yearMonth)),
  types: rank(tally(commitList, commit => commitType(commit.title))),
  night_types_22_6: rank(tally(nightCommits, commit => commitType(commit.title)), 5),
  conventional_pct: pct(count(commitList, commit => CONVENTIONAL.has(commitType(commit.title))), commits.size),
  per_mr_median: median([...tally([...commits.values()], ([, changeId]) => changeId).values()]),
};
// The date of the nth commit in time order, for each n reached
const MILESTONES = [100, 250, 500, 1000, 2500, 5000, 10000];
const commitTimesInOrder = [...commitTimes].sort((a, b) => a - b);
stats.commits.milestones = MILESTONES.filter(n => n <= commitTimesInOrder.length)
  .map(n => [n, commitTimesInOrder[n - 1].date]);
// Longest run of workdays (Monday to Friday) with a commit; weekends neither add to the run nor break it
const commitDays = new Set(commitTimes.map(time => time.date));
const DAY_MS = 86_400_000;
let best = 0;
let run = 0;
let bestEnd = null;
if (commitDays.size) {
  const lastMs = Date.parse(latest([...commitDays]));
  for (let ms = Date.parse(earliest([...commitDays])); ms <= lastMs; ms += DAY_MS) {
    const day = new Date(ms);
    if ((day.getUTCDay() + 6) % 7 >= 5) continue;
    const date = day.toISOString().slice(0, 10);
    run = commitDays.has(date) ? run + 1 : 0;
    if (run > best) {
      best = run;
      bestEnd = date;
    }
  }
}
stats.commits.longest_workday_streak = { workdays: best, ends: bestEnd };

// MRs
const merged = authored.filter(change => change.state === 'merged');
const TEMPLATE_SYNC = /\bsync(?: updates)? (?:with|from) (?:[\w-]+ )?template\b/i; // "sync with node-service template"
const syncs = merged.filter(change => TEMPLATE_SYNC.test(change.title));
const commentCount = change => count(change.activity, entry => entry.kind === 'comment');
stats.mrs = {
  opened: authored.length,
  merged: merged.length,
  by_project: rank(tally(authored, change => change.repo), 10),
  by_month: byKey(tally(authored, change => loc(change.created).yearMonth)),
  most_discussed: authored.map(change => [commentCount(change), change.title])
    .sort((a, b) => b[0] - a[0] || compare(a[1], b[1])).slice(0, 3),
  template_syncs: [syncs.length, new Set(syncs.map(change => change.repo_path)).size],
};
// Each MR: opened on, repo, title, state, days open until merged (the page writer reads these for the chapters)
const daysOpen = change => (change.merged ? daysBetween(loc(change.created), loc(change.merged)) : null);
stats.mr_titles = [...authored].sort((a, b) => loc(a.created) - loc(b.created))
  .map(change => [loc(change.created).date, change.repo, change.title, change.state, daysOpen(change)]);

// MR size: the change's own diff, lockfiles left out (the adapter counts it)
const sizeOf = change => change.size.add + change.size.rem;
const sizes = merged.map(sizeOf).sort((a, b) => a - b);
stats.mr_size = {
  median: median(sizes),
  mean: sizes.length ? round(mean(sizes)) : null,
  // Nearest rank: at least a quarter of the merged MRs are this size or bigger
  upper_quartile: sizes.length ? sizes[Math.ceil(0.75 * sizes.length) - 1] : null,
  biggest: maxTuple(merged.map(change => [sizeOf(change), change.title])),
};

// Reviews of the runner's MRs: first review wait, pushes after it, approval resets, who reviewed
const waitHours = [];
const commitsAfterReview = new Set();
const resets = new Counter();
const commentsByName = new Counter();
const mrsReviewedByName = new Counter();
for (const change of authored) {
  const reviews = change.activity.filter(entry => isReview(entry, change.author.username));
  const nameOf = entry => displayName(entry.who, entry.name);
  resets.addAll(change.activity.filter(entry => entry.kind === 'reset').map(entry => entry.who));
  commentsByName.addAll(reviews.filter(entry => entry.kind === 'comment').map(nameOf));
  mrsReviewedByName.addAll(new Set(reviews.map(nameOf)));
  if (reviews.length) {
    const first = earliest(reviews.map(entry => loc(entry.at)));
    waitHours.push(hoursBetween(loc(change.created), first));
    for (const [sha, [, commitChangeId]] of commits) {
      if (commitChangeId === change.id && committedAt.get(sha) > first) commitsAfterReview.add(sha);
    }
  }
}
stats.review_of_mine = {
  first_wait_h_median: median(waitHours),
  mrs_with_review: waitHours.length,
  commits_after_first_review: commitsAfterReview.size,
  approval_resets: resets.total(),
  resets_by_reviewer: rank(resets, 5),
  commenters: rank(commentsByName, 8),
  reviewers: rank(mrsReviewedByName, 5),
};

// Reviews the runner did: an approval or a comment on someone else's change (being added as reviewer does not count).
// Per month, a review spanning two months counts in both, so the monthly reviews_done can sum above reviews_done.mrs.
const reviewed = mineData.reviewed
  .map(entry => ({ ...entry, actions: entry.actions.filter(action => inWindow(action.at)) }));
const reviewedWithActions = reviewed.filter(entry => entry.actions.length);
const hasAction = (entry, kind) => entry.actions.some(action => action.kind === kind);
const reviewComments = reviewedWithActions.flatMap(entry =>
  entry.actions.filter(action => action.kind === 'comment').map(action => action.text));
const firstActivity = activityTimes.length ? earliest(activityTimes) : null;
const assigned = reviewed.filter(entry =>
  entry.asked && entry.author.username !== ME && firstActivity !== null && loc(entry.created) >= firstActivity);
const assignedWithActions = assigned.filter(entry => entry.actions.length);
const timesSaid = regex => sum(reviewComments.map(comment => [...comment.toLowerCase().matchAll(regex)].length));
const wordRegex = word => new RegExp(`\\b${word}\\b`, 'g');
stats.reviews_done = {
  mrs: reviewedWithActions.length,
  approved: count(reviewedWithActions, entry => hasAction(entry, 'approve')),
  commented: count(reviewedWithActions, entry => hasAction(entry, 'comment')),
  assigned_since_first_event: assigned.length,
  reviewed_of_assigned: assignedWithActions.length,
  first_event: firstActivity?.date ?? null,
  comments: reviewComments.length,
  comment_chars_mean: reviewComments.length
    ? round(sum(reviewComments.map(comment => comment.length)) / reviewComments.length)
    : null,
  question_marks: sum(reviewComments.map(comment => comment.split('?').length - 1)),
  words: {
    please: timesSaid(wordRegex('please')),
    however: timesSaid(wordRegex('however')),
    'for example': timesSaid(/for example/g),
  },
  labels: {
    nth: timesSaid(wordRegex('nth')),
    nitpick: timesSaid(wordRegex('nit(?:pick)?')),
    suggestion: timesSaid(wordRegex('suggestion')),
  },
  emoji_in_comments: rank(tally(
    reviewComments.flatMap(comment => [...comment.matchAll(/:([a-z_+-]+):/g)].map(match => match[1]))), 5),
  authors_reviewed: rank(tally(assignedWithActions.map(entry => entry.author.username)
    .filter(username => !isBot(username)), displayName), 5),
};
// How fast the runner reviews: change opened to their first approval or comment
const firstResponses = assignedWithActions.map(entry => {
  const at = earliest(entry.actions.map(action => loc(action.at)));
  return { at, hours: hoursBetween(loc(entry.created), at) };
});
const reviewHours = firstResponses.map(response => response.hours);
const TIERS = [[4, 'Under 4 hours'], [12, 'Under 12 hours'], [36, 'Under a day and a half'], [168, 'Under a week'],
  [Infinity, 'Over a week']];
stats.reviews_done.speed = {
  mrs: reviewHours.length,
  median_h: median(reviewHours),
  fastest_h: reviewHours.length ? round(Math.min(...reviewHours), 2) : null,
  under_1h: count(reviewHours, hours => hours < 1),
  tier: reviewHours.length ? TIERS.find(([limit]) => median(reviewHours) < limit)[1] : null,
};
stats.active_days = new Set(activityTimes.map(time => time.date)).size;

// Lines of the runner's commits: by language, repo, file; names, error messages, tests.
// Lockfiles are counted apart; a diff the site leaves out (too large) has no patch.
const DECLARATION = /\b(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
const ERROR = /new\s+(\w*(?:Error|Exception))\(\s*[`'"](.+?)[`'"]/;
const TEST_PATH = /(^|\/)(tests?|__tests__|__mocks__)\/|\.(spec|test)\./;
const CODE_LANGUAGES = ['TypeScript', 'JavaScript', 'GraphQL', 'Python', 'Java', 'Kotlin', 'Go'];
const fileChanges = [...commits].flatMap(([sha, [, changeId]]) => {
  if (!(sha in diffsBySha)) fail(`data/mine.json has no diff for commit ${sha}. Run the fetch again.`);
  const { repo, repo_path: repoPath } = changeById.get(changeId);
  return diffsBySha[sha].map(file => ({
    file, changeId, repo, repoPath, path: file.path,
    isLockfile: LOCKFILES.some(name => file.path.endsWith(name)),
    plus: countLines(file.patch ?? '', '+'), minus: countLines(file.patch ?? '', '-'),
    isTest: TEST_PATH.test(file.path),
    language: LANGUAGE_BY_EXT[extname(file.path).toLowerCase()] ?? 'Other',
  }));
});
const codeFileChanges = fileChanges.filter(change => !change.isLockfile);
const plusOf = list => sum(list.map(change => change.plus));
const pathByName = new Map();
const errors = []; // [message, file name, in a test]
const repoByRepoPath = new Map(authored.map(change => [change.repo_path, change.repo]));
const changeIdsByRepoPathAndPath = new Map();
for (const { file, changeId, repoPath, path, isTest } of codeFileChanges) {
  const repoPathAndPath = JSON.stringify([repoPath, path]);
  if (!changeIdsByRepoPathAndPath.has(repoPathAndPath)) changeIdsByRepoPathAndPath.set(repoPathAndPath, new Set());
  changeIdsByRepoPathAndPath.get(repoPathAndPath).add(changeId);
  for (const line of (file.patch ?? '').split('\n').filter(line => line.startsWith('+'))) {
    for (const declaration of line.matchAll(DECLARATION)) {
      if (!pathByName.has(declaration[1])) pathByName.set(declaration[1], path);
    }
    const error = line.match(ERROR);
    if (error) errors.push([error[2], basename(path), isTest]);
  }
}
const addedByRepo = tally(codeFileChanges, change => change.repo, change => change.plus);
const dayAndRepos = new Set([...commits]
  .map(([sha, [, changeId]]) => `${committedAt.get(sha).date} ${changeById.get(changeId).repo_path}`));
const repoCountByDay = [...tally([...dayAndRepos], dayAndRepo => dayAndRepo.split(' ')[0]).values()];
const errorByText = new Map(errors.map(([message, file]) => [JSON.stringify([message, file]), [message, file]]));
stats.diff = {
  added: plusOf(codeFileChanges),
  removed: sum(codeFileChanges.map(change => change.minus)),
  net: plusOf(codeFileChanges) - sum(codeFileChanges.map(change => change.minus)),
  new_files: count(codeFileChanges, change => change.file.added),
  deleted_files: count(codeFileChanges, change => change.file.deleted),
  test_added: plusOf(codeFileChanges.filter(change => change.isTest)),
  files_touched: changeIdsByRepoPathAndPath.size,
  repos_touched: new Set(codeFileChanges.map(change => change.repoPath)).size,
  languages: rank(tally(codeFileChanges, change => change.language, change => change.plus))
    .filter(([language]) => language !== 'Other'),
  added_by_repo: rank(addedByRepo),
  markdown_vs_code_by_repo: [...addedByRepo.keys()].map(repo => {
    const repoChanges = codeFileChanges.filter(change => change.repo === repo);
    return [repo, plusOf(repoChanges.filter(change => change.language === 'Markdown')),
      plusOf(repoChanges.filter(change => CODE_LANGUAGES.includes(change.language)))];
  }).sort((a, b) => b[1] + b[2] - (a[1] + a[2]) || compare(a[0], b[0])).slice(0, 5),
  lockfile_added: rank(tally(fileChanges.filter(change => change.isLockfile), change => basename(change.path),
    change => change.plus), 3),
  too_large_files: count(fileChanges, change => change.file.patch === null),
  longest_names: [...pathByName].map(([name, path]) => [name.length, name, basename(path)])
    .sort((a, b) => b[0] - a[0] || compare(a[1], b[1])).slice(0, 5),
  errors: errors.length,
  errors_in_tests: count(errors, error => error[2]),
  error_samples: [...errorByText.values()]
    .sort((a, b) => a[0].length - b[0].length || compareTuples(a, b)).slice(0, 30),
  files_by_mrs: [...changeIdsByRepoPathAndPath].map(([repoPathAndPath, changeIds]) => {
    const [repoPath, path] = JSON.parse(repoPathAndPath);
    return [changeIds.size, repoByRepoPath.get(repoPath), path];
  })
    .sort((a, b) => b[0] - a[0] || compareTuples(a.slice(1), b.slice(1))).slice(0, 6),
  repos_per_active_day: [
    repoCountByDay.length ? round(sum(repoCountByDay) / repoCountByDay.length, 1) : null,
    repoCountByDay.length ? Math.max(...repoCountByDay) : 0,
  ],
};

// CI
const pipelines = authored.flatMap(change => change.pipelines);
const allJobs = pipelines.flatMap(pipeline => pipeline.jobs);
stats.ci = {
  pipelines: pipelines.length,
  by_status: rank(tally(pipelines, pipeline => pipeline.status)),
  failed_jobs: rank(tally(allJobs.filter(job => job.status === 'failed'),
    job => JSON.stringify([job.name, job.stage])), 5)
    .map(([nameAndStage, failures]) => [JSON.parse(nameAndStage), failures]),
  most_pipelines_on_one_mr: maxTuple(authored.map(change => [change.pipelines.length, change.title])),
};
Object.assign(stats.ci, {
  jobs: allJobs.length,
  runner_hours: round(sum(allJobs.map(job => job.seconds)) / 3600, 1),
});
stats.emoji_received = authored.flatMap(change => change.reactions)
  .filter(reaction => reaction.who !== ME).map(reaction => [reaction.name, reaction.whoName]);

// Ticket to first MR and to last merge (Jira tickets saved by the skill; the rest of Jira is in stats_jira.mjs)
const lead = []; // [days to first MR, days to last merge, MR count, ticket key]
for (const ticket of jira) {
  const ticketRegex = new RegExp(`(?<![A-Z0-9])${ticket.key}(?!\\d)`, 'i');
  const changes = authored.filter(change => ticketRegex.test(change.title) || ticketRegex.test(change.branch || ''));
  if (!changes.length) continue;
  const created = loc(ticket.created);
  const mergedAt = changes.filter(change => change.merged).map(change => loc(change.merged));
  lead.push([daysBetween(created, earliest(changes.map(change => loc(change.created)))),
    mergedAt.length ? daysBetween(created, latest(mergedAt)) : null, changes.length, ticket.key]);
}
stats.jira_lead = {
  tickets_with_mrs: lead.length,
  median_days_to_first_mr: median(lead.map(entry => entry[0])),
  median_days_to_last_merge: median(lead.map(entry => entry[1]).filter(days => days !== null)),
  most_mrs: lead.length ? latest(lead, entry => entry[2]) : null,
};

// Per month, for the journal on the personal page. A month shows when anything happened in it.
// An MR counts in the month it was opened (its pipelines too: a pipeline is dated only through its MR),
// a merge in the month it was merged, a review in the month of the action, a first response in the month it was given.
const commitTimesByMonth = Object.groupBy(commitTimes, time => time.yearMonth);
const activityTimesByMonth = Object.groupBy(activityTimes, time => time.yearMonth);
const openedByMonth = Object.groupBy(authored, change => loc(change.created).yearMonth);
const mergedCountByMonth = tally(merged, change => loc(change.merged).yearMonth);
const reviewedCountByMonth = tally(reviewedWithActions.flatMap(entry =>
  [...new Set(entry.actions.map(action => loc(action.at).yearMonth))]));
const firstResponsesByMonth = Object.groupBy(firstResponses, response => response.at.yearMonth);
// The month of the first MR the runner opened in each repo
const firstChangeByRepo = new Map();
for (const change of [...authored].sort((a, b) => loc(a.created) - loc(b.created))) {
  if (!firstChangeByRepo.has(change.repo)) firstChangeByRepo.set(change.repo, change);
}
const firstReposByMonth = Object.groupBy([...firstChangeByRepo.keys()],
  repo => loc(firstChangeByRepo.get(repo).created).yearMonth);
const monthKeys = new Set([...Object.keys(commitTimesByMonth), ...Object.keys(activityTimesByMonth),
  ...Object.keys(openedByMonth), ...mergedCountByMonth.keys(), ...reviewedCountByMonth.keys()]);
stats.months = Object.fromEntries([...monthKeys].sort().map(month => {
  const opened = openedByMonth[month] ?? [];
  return [month, {
    commits: (commitTimesByMonth[month] ?? []).length,
    active_days: new Set((activityTimesByMonth[month] ?? []).map(time => time.date)).size,
    busiest_day: rank(tally(commitTimesByMonth[month] ?? [], time => time.date), 1)[0] ?? null,
    mrs_opened: opened.length,
    mrs_merged: mergedCountByMonth.get(month) ?? 0,
    first_mr_in_repo: (firstReposByMonth[month] ?? []).sort(compare),
    biggest_mr: maxTuple(opened.map(change => [sizeOf(change), change.title])),
    reviews_done: reviewedCountByMonth.get(month) ?? 0,
    review_first_response_median_h: median((firstResponsesByMonth[month] ?? []).map(response => response.hours)),
    failed_pipelines: count(opened.flatMap(change => change.pipelines), pipeline => pipeline.status === 'failed'),
  }];
}));

writeStats('stats_me.json', stats);
const { mr_titles: _mrTitles, ...statsWithoutTitles } = stats;
console.log(JSON.stringify(statsWithoutTitles, null, 1));
