// Unit tests for the season picks rules. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/services/seasonRules');
const { IPL_TEAMS } = require('../src/db/iplData');

const TEAMS = new Map(IPL_TEAMS.map(t => [t.id, t]));
const v = (effectiveFrom, teams, captain = teams[0]) => ({ effectiveFrom, teams, captain });

test('dates: next day, week start (Monday) and the lock', () => {
  assert.equal(rules.addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(rules.addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(rules.weekStart('2027-03-22'), '2027-03-22'); // a Monday
  assert.equal(rules.weekStart('2027-03-28'), '2027-03-22'); // the Sunday after it
  assert.equal(rules.weekStart('2027-03-24'), '2027-03-22');
  assert.equal(rules.effectiveFrom('2027-03-28'), '2027-03-29');
  assert.ok(rules.isDate('2027-03-28'));
  assert.ok(!rules.isDate('2027-3-28'));
  assert.ok(!rules.isDate(20270328));
});

test('the season phase follows the schedule', () => {
  const schedule = [{ date: '2027-03-26' }, { date: '2027-05-30' }, { date: '2027-04-10' }];
  assert.equal(rules.seasonInfo(schedule, '2027-03-01').phase, 'pre');
  assert.equal(rules.seasonInfo(schedule, '2027-03-26').phase, 'live');
  assert.equal(rules.seasonInfo(schedule, '2027-05-30').phase, 'live');
  const over = rules.seasonInfo(schedule, '2027-06-01');
  assert.deepEqual([over.phase, over.year, over.firstDate, over.lastDate], ['over', '2027', '2027-03-26', '2027-05-30']);
  assert.equal(rules.seasonInfo([], '2027-01-01').phase, 'off');
});

test('a squad is 4 different teams within 60 credits, with a captain among them', () => {
  assert.equal(rules.squadError(['csk', 'mi', 'pbks', 'gt'], 'csk', TEAMS), null); // 18+18+12+12 = 60
  assert.match(rules.squadError(['csk', 'mi', 'rcb', 'kkr'], 'csk', TEAMS), /67 credits/);
  assert.match(rules.squadError(['csk', 'mi', 'gt'], 'csk', TEAMS), /exactly 4/);
  assert.match(rules.squadError(['csk', 'csk', 'gt', 'lsg'], 'csk', TEAMS), /different/);
  assert.match(rules.squadError(['csk', 'mi', 'gt', 'xyz'], 'csk', TEAMS), /Unknown/);
  assert.match(rules.squadError(['csk', 'mi', 'gt', 'lsg'], 'rcb', TEAMS), /captain/);
  assert.match(rules.squadError('csk,mi,gt,lsg', 'csk', TEAMS), /exactly 4/);
});

test('the squad in force on a date is the latest one that has taken effect', () => {
  const versions = [v('2027-03-20', ['a']), v('2027-04-02', ['b']), v('2027-03-30', ['c'])];
  assert.equal(rules.squadOn(versions, '2027-03-19'), null);
  assert.deepEqual(rules.squadOn(versions, '2027-03-31').teams, ['c']);
  assert.deepEqual(rules.squadOn(versions, '2027-04-02').teams, ['b']);
});

test('changes are free before the season, then one swap a week', () => {
  const first = '2027-03-26'; // a Friday; that week runs Monday 22 to Sunday 28 March
  const start = ['csk', 'mi', 'pbks', 'gt'];
  // Before the season, and on the first match day itself (saved the day before): free.
  assert.ok(rules.swapCheck([v('2027-03-10', start)], '2027-03-20', first, ['rr', 'dc', 'lsg', 'gt']).free);
  assert.ok(rules.swapCheck([v('2027-03-10', start)], first, first, ['rr', 'dc', 'lsg', 'gt']).free);

  // Week one: measured against the squad that started the season.
  const versions = [v('2027-03-10', ['rr', 'dc', 'lsg', 'gt']), v(first, start)];
  let check = rules.swapCheck(versions, '2027-03-27', first, ['csk', 'mi', 'pbks', 'lsg']);
  assert.deepEqual([check.free, check.used, check.left], [false, 1, 0]);
  assert.equal(rules.swapCheck(versions, '2027-03-27', first, ['csk', 'mi', 'rr', 'lsg']).used, 2);
  // Changing only the captain is not a swap.
  assert.equal(rules.swapCheck(versions, '2027-03-27', first, start).used, 0);

  // A swap made on Wednesday, then a different swap on Friday of the same week: still measured
  // against Monday's squad, so the second one would be two swaps.
  const week2 = [...versions, v('2027-03-31', ['csk', 'mi', 'pbks', 'lsg'])];
  assert.equal(rules.swapCheck(week2, '2027-04-02', first, ['csk', 'mi', 'pbks', 'rr']).used, 1);
  assert.equal(rules.swapCheck(week2, '2027-04-02', first, ['csk', 'mi', 'dc', 'lsg']).used, 2);
  // Undoing Wednesday's swap is fine.
  assert.equal(rules.swapCheck(week2, '2027-04-02', first, start).used, 0);
  // A change taking effect next Monday starts a new week.
  assert.equal(rules.swapCheck(week2, '2027-04-05', first, ['csk', 'mi', 'pbks', 'rr']).used, 1);

  // Joining mid-season: the first squad is free, and is the starting point for that week.
  assert.ok(rules.swapCheck([], '2027-04-08', first, start).free);
  const joined = [v('2027-04-08', start)];
  assert.ok(rules.swapCheck(joined, '2027-04-08', first, ['rr', 'dc', 'lsg', 'gt']).free, 'replacing the only squad before it takes effect');
  assert.equal(rules.swapCheck(joined, '2027-04-09', first, ['rr', 'dc', 'lsg', 'gt']).used, 3);
});

test('underdogs: fewer than 20% of at least 10 entries', () => {
  const squads = Array.from({ length: 10 }, (_, i) => ({ teams: i < 2 ? ['csk', 'mi'] : (i < 3 ? ['gt'] : ['mi']) }));
  // csk 2 of 10 = 20%: not an underdog. gt 1 of 10: underdog. lsg 0: underdog.
  assert.deepEqual([...rules.underdogTeams(squads, ['csk', 'gt', 'lsg', 'mi'])].sort(), ['gt', 'lsg']);
  assert.equal(rules.underdogTeams(squads.slice(0, 9), ['gt']).size, 0);
});

test('points for a squad from one match', () => {
  const squad = { teams: ['csk', 'mi', 'pbks', 'gt'], captain: 'csk' };
  const league = { team1: 'csk', team2: 'rcb', stage: 'league', tossWinner: 'csk', result: { winner: 'csk' } };
  assert.equal(rules.squadMatchPoints(squad, league).points, 4); // captain: 2 x 2
  assert.equal(rules.squadMatchPoints(squad, league, { tossOn: true }).points, 5); // + toss, not doubled
  const final = { team1: 'mi', team2: 'gt', stage: 'final', tossWinner: 'mi', result: { winner: 'gt' } };
  assert.equal(rules.squadMatchPoints(squad, final, { underdogs: new Set(['gt']) }).points, 7); // 6 + 1 underdog
  assert.equal(rules.squadMatchPoints(squad, final, { tossOn: true }).points, 7); // gt 6, mi toss 1
  const noResult = { team1: 'csk', team2: 'mi', stage: 'qualifier2', result: { isDraw: true } };
  assert.equal(rules.squadMatchPoints(squad, noResult).points, 6); // csk 2 x 2, mi 2
  const notMine = { team1: 'rcb', team2: 'kkr', stage: 'league', tossWinner: 'rcb', result: { winner: 'rcb' } };
  assert.deepEqual(rules.squadMatchPoints(squad, notMine, { tossOn: true }), { points: 0, parts: [] });
});

test('toss points: +1 when the squad has the toss winner', () => {
  const squad = { teams: ['csk', 'mi', 'pbks', 'gt'], captain: 'csk' };
  assert.equal(rules.squadTossPoints(squad, { team1: 'csk', team2: 'rcb', tossWinner: 'csk' }).points, 1);
  assert.equal(rules.squadTossPoints(squad, { team1: 'csk', team2: 'rcb', tossWinner: 'rcb' }).points, 0);
  assert.equal(rules.squadTossPoints(squad, { team1: 'csk', team2: 'rcb', tossWinner: null }).points, 0);
  assert.equal(rules.squadTossPoints(squad, { team1: 'csk', team2: 'rcb', tossWinner: 'mi' }).points, 0);
});
