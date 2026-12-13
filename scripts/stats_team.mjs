// Team stats into stats_team.json: per team totals, awards, facts, guess-who cards, how-it-works numbers, oddities.
// Each MR counts for one team (common.teamOf). Every number on the team page comes from here.
import {
  TEAMS, load, loc, teamOf, inWindow, isReview, median, middleValue, mean, sum, round, count,
  pct, Counter, tally, rank, compare, maxTuple, minTuple, earliest, hoursBetween, secondsBetween, daysBetween,
  displayName, writeStats,
} from './common.mjs';

const allMrs = load('team').changes.filter(change => inWindow(change.created));
const siteNameByUsername = Object.fromEntries(allMrs.map(mr => [mr.author.username, mr.author.name]));
// Config names win: a site name can be in another order or spelling than the Jira one
const nameOf = username => displayName(username, siteNameByUsername[username] ?? username);
const hours = mr => hoursBetween(loc(mr.created), loc(mr.merged));
const size = mr => mr.size.add + mr.size.rem;
const openedHour = mr => loc(mr.created).hour;
const author = mr => nameOf(mr.author.username);
const SIZE_BANDS = [['1-149', 1, 149], ['150-400', 150, 400], ['401+', 401, 10 ** 9]];
const padded = number => String(number).padStart(2, '0');
const topOf = values => rank(tally(values), 1)[0][0];

const pushes = mr => mr.activity.filter(entry => entry.kind === 'push');

/** Approvals, comments and change requests by someone other than the author, bots left out. */
const reviews = mr => mr.activity.filter(entry => isReview(entry, mr.author.username));

const mergedLateFriday = mr => mr.merged && loc(mr.merged).weekday === 4 && loc(mr.merged).hour >= 16;

/** Minutes since 6:00, so a merge at 03:16 counts as later than one at 22:23. */
function minutesIntoNight(mr) {
  const time = loc(mr.merged);
  return (((time.hour - 6) % 24 + 24) % 24) * 60 + time.minute;
}

const stats = {};
for (const team of TEAMS) {
  const mrs = allMrs.filter(mr => teamOf(mr) === team.id);
  const merged = mrs.filter(mr => mr.merged);
  const mrsByAuthor = new Map();
  for (const mr of mrs) {
    if (!mrsByAuthor.has(mr.author.username)) mrsByAuthor.set(mr.author.username, []);
    mrsByAuthor.get(mr.author.username).push(mr);
  }
  const authorUsernames = [...mrsByAuthor.keys()];
  const teamStats = {
    members: team.members, mrs: mrs.length, merged: merged.length,
    comments: sum(mrs.map(mr => mr.comments)),
    repos: new Set(mrs.map(mr => mr.repo_path)).size,
    months: Array.from({ length: 12 }, (_, index) => count(mrs, mr => loc(mr.created).month === index + 1)),
    mrs_by_author: Object.fromEntries([...mrsByAuthor]
      .map(([username, authorMrs]) => [nameOf(username), authorMrs.length])
      .sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))),
  };

  // Awards: per author, ties kept (names in order). Rate awards need 10+ MRs.
  const regulars = authorUsernames.filter(username => mrsByAuthor.get(username).length >= 10);
  const winners = (score, pool, lowest = false) => {
    const scoreByUsername = new Map(pool.map(username => [username, score(mrsByAuthor.get(username))]));
    if (!scoreByUsername.size) return null;
    const top = (lowest ? Math.min : Math.max)(...scoreByUsername.values());
    const topNames = pool.filter(username => scoreByUsername.get(username) === top).map(nameOf);
    return [topNames.sort(compare), round(top, 1)];
  };
  const regularsWithMerges = regulars.filter(username => mrsByAuthor.get(username).some(mr => mr.merged));

  teamStats.awards = {
    early_bird_5_8: winners(authorMrs => count(authorMrs, mr => openedHour(mr) >= 5 && openedHour(mr) < 8),
      authorUsernames),
    night_owl_20_6: winners(authorMrs => count(authorMrs, mr => openedHour(mr) >= 20 || openedHour(mr) < 6),
      authorUsernames),
    speed_median_h: winners(authorMrs => middleValue(authorMrs.filter(mr => mr.merged).map(hours)),
      regularsWithMerges, true),
    debate_comments_per_mr: winners(authorMrs => mean(authorMrs.map(mr => mr.comments)), regulars),
    friday_after_16: winners(authorMrs => count(authorMrs, mergedLateFriday), authorUsernames),
    explorer_repos: winners(authorMrs => new Set(authorMrs.map(mr => mr.repo_path)).size, authorUsernames),
    weekend: winners(authorMrs => count(authorMrs, mr => loc(mr.created).weekday >= 5), authorUsernames),
    home_repo: rank(tally(mrs, mr => mr.repo), 1),
  };
  teamStats.facts = {
    longest_lived: maxTuple(merged.map(mr =>
      [daysBetween(loc(mr.created), loc(mr.merged)), author(mr), mr.title])),
    most_discussed: maxTuple(mrs.map(mr => [mr.comments, author(mr), mr.title])),
  };
  teamStats.cards = [...mrsByAuthor]
    .filter(([, authorMrs]) => authorMrs.length >= 10)
    .map(([username, authorMrs]) => ({
      name: nameOf(username), mrs: authorMrs.length,
      repos: new Set(authorMrs.map(mr => mr.repo_path)).size,
      home_repo: topOf(authorMrs.map(mr => mr.repo)), peak_hour: topOf(authorMrs.map(openedHour)),
      day: topOf(authorMrs.map(mr => loc(mr.created).dayName)),
      median_h: median(authorMrs.filter(mr => mr.merged).map(hours)),
      comments_per_mr: round(mean(authorMrs.map(mr => mr.comments)), 1),
    }));

  // How the team works
  const sizes = merged.map(size).filter(mrSize => mrSize > 0);
  const inBand = (low, high) => merged.filter(mr => size(mr) >= low && size(mr) <= high);
  const firstReviewByMr = new Map();
  const reviewersByName = new Counter();
  const resetsByName = new Counter();
  const changeRequestsByName = new Counter();
  for (const mr of mrs) {
    const mrReviews = reviews(mr);
    if (mrReviews.length) firstReviewByMr.set(mr.id, earliest(mrReviews.map(entry => loc(entry.at))));
    reviewersByName.addAll(new Set(mrReviews.map(entry => nameOf(entry.who))));
    for (const entry of mr.activity) {
      if (entry.kind === 'reset') resetsByName.add(nameOf(entry.who));
      if (entry.kind === 'request_changes') changeRequestsByName.add(nameOf(entry.who));
    }
  }
  const totalReviews = reviewersByName.total();
  const authorCountsByRepo = new Map();
  for (const mr of mrs) {
    if (!authorCountsByRepo.has(mr.repo)) authorCountsByRepo.set(mr.repo, new Counter());
    authorCountsByRepo.get(mr.repo).add(author(mr));
  }
  teamStats.how = {
    first_review_wait_h: median(mrs.filter(mr => firstReviewByMr.has(mr.id))
      .map(mr => hoursBetween(loc(mr.created), firstReviewByMr.get(mr.id)))),
    merge_h_by_size: Object.fromEntries(
      SIZE_BANDS.map(([band, low, high]) => [band, median(inBand(low, high).map(hours))])),
    size_median: median(sizes), pct_under_150: pct(count(sizes, mrSize => mrSize < 150), sizes.length),
    reviews: totalReviews,
    top_reviewers: rank(reviewersByName, 5)
      .map(([name, reviewCount]) => [name, reviewCount, pct(reviewCount, totalReviews)]),
    approvals_reset: resetsByName.total(), top_approval_resets: rank(resetsByName, 3),
    requested_changes: changeRequestsByName.total(),
    top_change_requesters: rank(changeRequestsByName, 3),
    pct_merges_on_friday: pct(count(merged, mr => loc(mr.merged).weekday === 4), merged.length),
    merges_by_weekday: rank(tally(merged, mr => loc(mr.merged).dayShort)),
    one_person_repos_10plus_80pct: [...authorCountsByRepo].flatMap(([repo, authorCounts]) => {
      const [[topAuthor, topCount]] = rank(authorCounts, 1);
      const total = authorCounts.total();
      return total >= 10 && topCount / total >= 0.8 ? [[repo, topAuthor, topCount, total]] : [];
    }).sort((a, b) => compare(a[0], b[0])),
  };
  teamStats.odd = {
    fastest_merge_s: minTuple(merged.map(mr =>
      [round(secondsBetween(loc(mr.created), loc(mr.merged))), author(mr), mr.title])),
    most_pushes: maxTuple(mrs.map(mr => [pushes(mr).length, author(mr), mr.title])),
    biggest_merged: maxTuple(merged.map(mr => [size(mr), author(mr), mr.title])),
    latest_merge: maxTuple(merged.map(mr => {
      const time = loc(mr.merged);
      return [minutesIntoNight(mr), `${time.dayShort} ${padded(time.day)} ${time.monthShort} ${time.clock}`, author(mr),
        mr.title];
    })),
  };
  stats[team.id] = teamStats;
}
writeStats('stats_team.json', stats);
const mrsByTeamId = Object.entries(stats).map(([teamId, teamStats]) => `'${teamId}': ${teamStats.mrs}`).join(', ');
console.log('written stats_team.json:', `{${mrsByTeamId}}`, 'MRs');
