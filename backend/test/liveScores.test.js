// Unit tests for the CricAPI call budget. No network: fetch is replaced with a fake.
// Run with `npm test` in backend/.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

process.env.LIVE_MATCH_PROVIDER = 'cricapi';
process.env.CRICAPI_KEY = 'test-key';
process.env.CRICAPI_DAILY_LIMIT = '7';

const { getEffectiveSchedule, getLiveDiagnostics, _testing } = require('../src/services/liveScores');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

let now;
let calls;
let finished; // whether the fake feed reports LSG v DC (2026-04-01) as finished
let fail;     // make every call answer like an exhausted key
let current;  // what currentMatches returns

function json(body) {
  return { ok: true, json: async () => body };
}

global.fetch = async (url) => {
  const endpoint = new URL(url).pathname.split('/').pop();
  calls.push(endpoint);
  if (fail) return json({ status: 'failure', reason: 'hits limit reached' });
  if (endpoint === 'currentMatches') return json({ status: 'success', data: current });
  if (endpoint === 'series') return json({ status: 'success', data: [{ id: 's1', name: 'Indian Premier League 2026' }] });
  if (endpoint === 'series_info') {
    const matchList = finished ? [{
      id: 'x1',
      name: 'Lucknow Super Giants vs Delhi Capitals, 5th Match, Indian Premier League 2026',
      teams: ['Lucknow Super Giants', 'Delhi Capitals'],
      dateTimeGMT: '2026-04-01T14:00:00',
      matchEnded: true,
      status: 'Delhi Capitals won by 5 wkts',
    }] : [];
    return json({ status: 'success', data: { matchList } });
  }
  throw new Error(`unexpected endpoint ${endpoint}`);
};

beforeEach(() => {
  _testing.reset();
  _testing.setClock(() => now);
  calls = [];
  finished = false;
  fail = false;
  current = [];
});

test('requests arriving together share one refresh', async () => {
  now = Date.parse('2026-05-10T03:00:00Z'); // no static match that day
  await Promise.all([1, 2, 3, 4, 5].map(() => getEffectiveSchedule()));
  assert.deepEqual(calls, ['currentMatches', 'series', 'series_info']);
});

test('outside match hours it refreshes every 6 hours and reuses the series ID', async () => {
  now = Date.parse('2026-05-10T03:00:00Z');
  await getEffectiveSchedule();
  assert.equal(calls.length, 3);

  now += 5 * HOUR;
  await getEffectiveSchedule();
  assert.equal(calls.length, 3, 'no refresh before 6 hours');
  assert.equal(getLiveDiagnostics().mode, 'idle');

  now += 1 * HOUR;
  await getEffectiveSchedule();
  assert.deepEqual(calls.slice(3), ['currentMatches', 'series_info'], 'series ID is cached');
});

test('during a match day it refreshes every 20 minutes until the result is in', async () => {
  now = Date.parse('2026-04-01T12:00:00Z'); // LSG v DC, no result in the static schedule
  await getEffectiveSchedule();
  assert.equal(getLiveDiagnostics().mode, 'match-window');
  assert.equal(calls.length, 3);

  now += 10 * MIN;
  await getEffectiveSchedule();
  assert.equal(calls.length, 3, 'no refresh before 20 minutes');

  finished = true;
  now += 10 * MIN;
  const schedule = await getEffectiveSchedule();
  assert.equal(calls.length, 5);
  const m05 = schedule.find((m) => m.id === 'm05');
  assert.equal(m05.suggestedResult?.winner, 'dc');
  assert.equal(getLiveDiagnostics().mode, 'idle', 'result in, so back to the slow rate');
});

test('never makes more calls than the daily limit, then resets the next UTC day', async () => {
  now = Date.parse('2026-04-01T09:00:00Z');
  for (let i = 0; i < 10; i++) {
    await getEffectiveSchedule();
    now += 20 * MIN;
  }
  assert.equal(calls.length, 7, 'CRICAPI_DAILY_LIMIT=7 in this test');
  assert.match(getLiveDiagnostics().lastError, /Daily CricAPI budget used/);

  now = Date.parse('2026-04-02T10:00:00Z');
  await getEffectiveSchedule();
  assert.equal(calls.length, 10, 'new day, new budget (series ID is over 24 h old, so 3 calls)');
  assert.equal(getLiveDiagnostics().lastError, null);
});

test('a refused key backs off for 15 minutes and keeps the last good data', async () => {
  now = Date.parse('2026-04-01T12:00:00Z');
  finished = true;
  await getEffectiveSchedule();
  assert.equal(getLiveDiagnostics().cachedMatchCount, 1);

  fail = true;
  now += 6 * HOUR; // idle again (result is in), so a refresh is due
  await getEffectiveSchedule();
  const after = calls.length;
  assert.match(getLiveDiagnostics().lastError, /hits limit reached/);
  assert.equal(getLiveDiagnostics().cachedMatchCount, 1, 'old results kept');

  now += 10 * MIN;
  await getEffectiveSchedule();
  assert.equal(calls.length, after, 'no retry during back-off');
});

test('playoff stage and toss are read from the feed, and the toss check counts every series', async () => {
  now = Date.parse('2026-05-26T15:00:00Z');
  current = [
    {
      id: 'p1',
      name: 'Chennai Super Kings vs Mumbai Indians, Qualifier 1, Indian Premier League 2026',
      teams: ['Chennai Super Kings', 'Mumbai Indians'],
      dateTimeGMT: '2026-05-26T14:00:00',
      matchEnded: false,
      status: 'Mumbai Indians won the toss and elected to bowl',
    },
    // Not an IPL match: filtered out of the schedule, but it still tells us the feed reports tosses.
    { id: 'i1', name: 'India vs Australia, 2nd Test', teams: ['India', 'Australia'], status: 'Australia won the toss and elected to bat' },
    { id: 'i2', name: 'England vs South Africa, 1st ODI', teams: ['England', 'South Africa'], status: 'Match not started' },
  ];
  const schedule = await getEffectiveSchedule();
  const q1 = schedule.find((m) => m.team1 === 'csk' && m.team2 === 'mi' && m.date === '2026-05-26');
  assert.ok(q1, 'the playoff fixture is in the schedule');
  assert.equal(q1.stage, 'qualifier1');
  assert.equal(q1.tossWinner, 'mi');
  assert.equal(q1.suggestedResult, null, 'a toss is not a result');
  const check = getLiveDiagnostics().tossCheck;
  assert.equal(check.currentMatches, 3);
  assert.equal(check.withToss, 2);
  assert.match(check.example, /won the toss/);
});

test('the newest IPL season is followed once it starts within a week', () => {
  const filters = ['ipl', 'indian premier league'];
  const rows = [
    { id: 'wpl', name: "Women's Premier League 2027", startDate: '2027-02-10' },
    { id: 'old', name: 'Indian Premier League 2026', startDate: '2026-03-28' },
    { id: 'new', name: 'Indian Premier League 2027', startDate: '2027-03-26' },
  ];
  const pick = (today, list = rows) => _testing.pickSeries(list, filters, today)?.id;
  assert.equal(pick('2026-12-04'), 'old', 'off-season: keep last season');
  assert.equal(pick('2027-03-19'), 'new', 'a week before the first match');
  assert.equal(pick('2027-05-01'), 'new');
  // Order in the search results doesn't matter, and a missing startDate falls back to the year in the name.
  assert.equal(pick('2027-04-01', [rows[2], { id: 'old2', name: 'Indian Premier League 2026' }]), 'new');
  assert.equal(pick('2027-04-01', [{ id: 'nodate', name: 'Indian Premier League 2027' }, rows[1]]), 'nodate');
  // Only upcoming seasons listed: the nearest one.
  assert.equal(pick('2026-12-04', [rows[2], { id: 'later', name: 'Indian Premier League 2028', startDate: '2028-03-20' }]), 'new');
  assert.equal(pick('2026-12-04', [rows[0]]), undefined, 'no IPL series at all');
});
