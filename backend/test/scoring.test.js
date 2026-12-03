// Unit tests for the shared points rules. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const scoring = require('../src/services/scoring');

test('points by stage under the current rules', () => {
  assert.deepEqual(scoring.matchPoints('league'), { win: 2, noResult: 1 });
  for (const stage of ['qualifier1', 'eliminator', 'qualifier2']) {
    assert.deepEqual(scoring.matchPoints(stage), { win: 4, noResult: 2 }, stage);
  }
  assert.deepEqual(scoring.matchPoints('final'), { win: 6, noResult: 3 });
  // A match without a stage is a league match.
  assert.deepEqual(scoring.matchPoints(undefined), { win: 2, noResult: 1 });
});

test('games on the old rules score every match 2 / 1, even the final', () => {
  assert.deepEqual(scoring.matchPoints('final', 1), { win: 2, noResult: 1 });
  assert.deepEqual(scoring.matchPoints('eliminator', 1), { win: 2, noResult: 1 });
});

test('the stage is read from the live feed\'s match name', () => {
  const cases = [
    ['Punjab Kings vs Royal Challengers Bengaluru, Qualifier 1, Indian Premier League 2025', 'qualifier1'],
    ['Gujarat Titans vs Mumbai Indians, Eliminator, Indian Premier League 2025', 'eliminator'],
    ['Punjab Kings vs Mumbai Indians, Qualifier 2, Indian Premier League 2025', 'qualifier2'],
    ['Royal Challengers Bengaluru vs Punjab Kings, Final, Indian Premier League 2025', 'final'],
    ['Mumbai Indians vs Chennai Super Kings, 38th Match, Indian Premier League 2025', null],
    ['India vs Australia, 2nd Semi-Final, ICC Champions Trophy', null],
    ['', null],
    [undefined, null],
  ];
  for (const [name, expected] of cases) assert.equal(scoring.stageFromName(name), expected, name);
});

test('the toss winner is read from an in-play status', () => {
  assert.equal(scoring.tossWinnerNameFromStatus('Mumbai Indians won the toss and elected to bat'), 'Mumbai Indians');
  assert.equal(scoring.tossWinnerNameFromStatus('Chennai Super Kings have won the toss and chose to field'), 'Chennai Super Kings');
  assert.equal(scoring.tossWinnerNameFromStatus('Mumbai Indians won by 5 wkts'), null);
  assert.equal(scoring.tossWinnerNameFromStatus('Match not started'), null);
  assert.equal(scoring.tossWinnerNameFromStatus(null), null);
});

test('a team has reached the playoffs once it is in Qualifier 1 or the Eliminator', () => {
  const schedule = [
    { stage: 'league', team1: 'lsg', team2: 'dc' },
    { stage: 'qualifier1', team1: 'csk', team2: 'mi' },
    { stage: 'eliminator', team1: 'rcb', team2: 'kkr' },
    { stage: 'qualifier2', team1: 'mi', team2: 'rcb' },
    { stage: 'final', team1: 'csk', team2: 'gt' },
  ];
  assert.deepEqual([...scoring.playoffTeams(schedule)].sort(), ['csk', 'kkr', 'mi', 'rcb']);
  assert.equal(scoring.playoffTeams([]).size, 0);
});

test('stage names are validated', () => {
  assert.ok(scoring.isStage('final'));
  assert.ok(!scoring.isStage('semi'));
  assert.ok(!scoring.isStage({}));
});
