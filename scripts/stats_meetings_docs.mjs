// Calendar and Confluence stats into stats_meetings_docs.json.
// Calendar: data/calendar/*.jsonl, one compact event per line (see SKILL.md). Out-of-office and other
// personal events are left out entirely: only work events with other people count.
// Confluence: data/confluence.json, the runner's pages, whiteboards and comments.
// data/mine.json is optional: without it, the commits-per-meeting-day numbers are left out (the no-code mode).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  Counter, tally, rank, byMonth, count, median, hoursBetween, inWindow, load, loc, maxTuple, earliest, ownCommits,
  pct, round, sum, words, writeStats,
} from './common.mjs';

const DAY_MS = 86_400_000;
const calendarFiles = existsSync('data/calendar')
  ? readdirSync('data/calendar').filter(name => name.endsWith('.jsonl') && !name.startsWith('.')).sort()
  : [];
const events = calendarFiles.flatMap(file => readFileSync(`data/calendar/${file}`, 'utf8').split('\n')
  .filter(Boolean).map(line => JSON.parse(line)));
const work = events.filter(event => event.type === 'DEFAULT' && event.start.includes('T') && event.attendees > 1
  && !event.free && inWindow(event.start));
const meetings = work.filter(event => ['accepted', 'organizer', 'tentative'].includes(event.me));
const hours = event => hoursBetween(loc(event.start), loc(event.end));
// Titles only of meetings with 3 or more people: a private event with one guest never shows its title
const groupMeetings = meetings.filter(event => event.attendees >= 3);

// Window: first to last day with any work event, so weeks match the data
const days = [...new Set(work.map(event => loc(event.start).date))].sort();
const spanDays = days.length ? (Date.parse(days.at(-1)) - Date.parse(days[0])) / DAY_MS + 1 : 0; // dates parse as UTC
const weeks = spanDays / 7;
const meetingDays = new Set(meetings.map(event => loc(event.start).date));

const meetingHours = sum(meetings.map(hours));
const hasCode = existsSync('data/mine.json');
const stats = {
  calendar: {
    first_day: days[0] ?? null,
    last_day: days.at(-1) ?? null,
    meetings: meetings.length,
    meeting_hours: round(meetingHours, 1),
    hours_per_week: weeks ? round(meetingHours / weeks, 1) : null,
    unanswered: count(work, event => event.me === 'needsAction'),
    declined: count(work, event => event.me === 'declined'),
    recurring_pct: pct(count(meetings, event => event.recurring), meetings.length),
    organized: count(meetings, event => event.organizer_self),
    biggest: groupMeetings.length ? maxTuple(groupMeetings.map(event => [event.attendees, event.summary])) : null,
    most_repeated: rank(tally(groupMeetings, event => event.summary), 5),
    by_month: byMonth({
      meetings: tally(meetings, event => loc(event.start).yearMonth),
      meeting_hours: tally(meetings, event => loc(event.start).yearMonth, hours),
    }),
  },
};
if (hasCode) {
  // The runner's commits per working day, with and without meetings.
  // A working day is a weekday in the calendar range with any activity on the code site or any meeting.
  const mineData = load('mine');
  const commits = ownCommits(mineData.authored.filter(change => inWindow(change.created)));
  const commitCountByDate = tally([...commits.values()], ([commit]) => loc(commit.at).date);
  const codeDays = new Set(mineData.activity_times.filter(inWindow).map(time => loc(time).date));
  const workdays = Array.from({ length: spanDays }, (_, n) => new Date(Date.parse(days[0]) + n * DAY_MS))
    .filter(day => (day.getUTCDay() + 6) % 7 < 5) // Monday is 0
    .map(day => day.toISOString().slice(0, 10))
    .filter(date => codeDays.has(date) || meetingDays.has(date));
  const perDay = dates =>
    (dates.length ? round(sum(dates.map(date => commitCountByDate.get(date) ?? 0)) / dates.length, 1) : null);
  const withMeetings = workdays.filter(date => meetingDays.has(date));
  const withoutMeetings = workdays.filter(date => !meetingDays.has(date));
  stats.calendar.commits_per_day_with_meetings = [perDay(withMeetings), withMeetings.length];
  stats.calendar.commits_per_day_without_meetings = [perDay(withoutMeetings), withoutMeetings.length];
}
const hoursByWeekday = new Counter();
for (const event of meetings) hoursByWeekday.add(loc(event.start).dayShort, hours(event));
stats.calendar.hours_by_weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
  .map(day => [day, round(hoursByWeekday.get(day) ?? 0, 1)]);

const docs = existsSync('data/confluence.json') ? load('confluence').filter(doc => inWindow(doc.modified)) : [];
const comments = docs.filter(doc => doc.type === 'comment');
stats.confluence = {
  by_type: rank(tally(docs, doc => doc.type)),
  comments_by_page: rank(tally(comments, doc => doc.title.replace(/^Re: /, ''))),
  comments_with_question: count(comments, doc => doc.text.includes('?')),
  shortest_comment: comments.length ? earliest(comments.map(doc => doc.text), text => text.length) : null,
  comment_words_median: median(comments.map(doc => words(doc.text).length)),
  // Comments only: a page's date is its latest edit by anyone, so it does not say when the runner worked on it
  by_month: byMonth({ comments: tally(comments, doc => loc(doc.modified).yearMonth) }),
};
writeStats('stats_meetings_docs.json', stats);
console.log(JSON.stringify(stats, null, 1));
