// Jira stats into stats_jira.json, from data/jira.json, data/jira_status_history.json and
// data/jira_status_categories.json.
// Needs no code data, so the no-code mode uses it too. Status categories (new, in progress, done) stand in for
// status names, so any workflow works.
import { existsSync } from 'node:fs';
import {
  CFG, load, loc, inWindow, median, round, sum, count, pct, Counter, tally, rank, byMonth, compare, earliest, latest,
  fail, daysBetween, secondsBetween, writeStats,
} from './common.mjs';

const jira = load('jira');
const historyByTicket = existsSync('data/jira_status_history.json') ? load('jira_status_history') : {};
const categoryByLowerStatus = new Map(Object.entries(load('jira_status_categories'))
  .map(([status, statusCategory]) => [status.toLowerCase(), statusCategory]));
const usedStatuses = new Set(jira.map(ticket => ticket.status));
for (const history of Object.values(historyByTicket)) {
  for (const [, from, to] of history.changes) usedStatuses.add(from).add(to);
}
const missing = [...usedStatuses].filter(status => !categoryByLowerStatus.has(status.toLowerCase())).sort();
if (missing.length) {
  fail(`No status category for [${missing.map(status => `'${status}'`).join(', ')}]. ` +
    'Add them to data/jira_status_categories.json from listJiraStatuses.');
}
const category = status => categoryByLowerStatus.get(status.toLowerCase());

const createdAt = ticket => loc(ticket.created);
const createdPerDay = tally(jira, ticket => createdAt(ticket).date);
const [busiestDay, busiestCount] = rank(createdPerDay, 1)[0] ?? [null, 0];
const stillOpen = jira.filter(ticket => category(ticket.status) !== 'done');
const oldest = stillOpen.length ? earliest(stillOpen, createdAt) : null;
const until = loc(CFG.until);
const stats = {
  jira: {
    tickets: jira.length, done: jira.length - stillOpen.length,
    by_project: rank(tally(jira, ticket => ticket.key.split('-')[0])),
    by_type: rank(tally(jira, ticket => ticket.type ?? null)),
    by_status: rank(tally(jira, ticket => ticket.status)),
    by_label: rank(tally(jira.flatMap(ticket => ticket.labels ?? [])), 3),
    by_month: byMonth({
      created: tally(jira.filter(ticket => inWindow(ticket.created)), ticket => createdAt(ticket).yearMonth),
      resolved: tally(jira.filter(ticket => ticket.resolved && inWindow(ticket.resolved)),
        ticket => loc(ticket.resolved).yearMonth),
    }),
    busiest_created_day: [busiestDay, busiestCount],
    first: jira.length ? earliest(jira, createdAt).key : null,
    latest: jira.length ? latest(jira, createdAt).key : null,
    oldest_open: oldest ? [oldest.key, oldest.status, daysBetween(createdAt(oldest), until)] : null,
  },
};

// Status history: first move into "in progress" to first move into "done"; time in statuses named "review";
// moves back to an earlier category
const RANK = { new: 0, indeterminate: 1, done: 2 };
const flow = [];
const movesBack = [];
const changeWeekdays = new Counter();
let changesTotal = 0;
for (const [ticket, history] of Object.entries(historyByTicket)) {
  const changes = history.changes.map(([at, from, to]) =>
    ({ at, time: loc(at), to, fromCategory: category(from), toCategory: category(to) }));
  const changesInWindow = changes.filter(change => inWindow(change.at));
  changesTotal += changesInWindow.length;
  changeWeekdays.addAll(changesInWindow.map(change => change.time.dayShort));
  const start = changes.find(change => change.toCategory === 'indeterminate')?.time;
  const end = changes.find(change => change.toCategory === 'done' && start && change.time > start);
  movesBack.push(...changesInWindow
    .filter(change => RANK[change.toCategory] < RANK[change.fromCategory])
    .map(change => [ticket, change.to]));
  if (!(start && end && inWindow(end.at))) continue;
  const inReviewSeconds = sum(changes.map((change, index) => {
    const isReview = change.to.toLowerCase().includes('review');
    if (!isReview || change.time < start || change.time >= end.time) return 0;
    return secondsBetween(change.time, index + 1 < changes.length ? changes[index + 1].time : end.time);
  }));
  flow.push([ticket, secondsBetween(start, end.time) / 86400, inReviewSeconds / 86400]);
}
if (Object.keys(historyByTicket).length) {
  stats.jira_flow = {
    tickets: flow.length, median_days: median(flow.map(([, days]) => days)),
    median_review_days: median(flow.map(([, , reviewDays]) => reviewDays)),
    review_share_pct: pct(sum(flow.map(([, , reviewDays]) => reviewDays)), sum(flow.map(([, days]) => days))),
    longest: flow.map(([ticket, days]) => [round(days, 1), ticket])
      .sort((a, b) => b[0] - a[0] || compare(a[1], b[1])).slice(0, 2),
    same_day: count(flow, ([, days]) => days < 1),
    status_changes: changesTotal, change_weekdays: rank(changeWeekdays),
    moves_back: movesBack.length, tickets_moved_back: new Set(movesBack.map(([ticket]) => ticket)).size,
    moves_back_to: rank(tally(movesBack, ([, to]) => to), 3),
  };
}
writeStats('stats_jira.json', stats);
console.log(JSON.stringify(stats, null, 1));
