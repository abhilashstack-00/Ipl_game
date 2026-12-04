// Unit tests for the static teams and schedule. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { IPL_TEAMS, MATCH_SCHEDULE, CURRENT_SEASON } = require('../src/db/iplData');
const { TEST_PLAYOFF_MATCHES } = require('../src/db/testFixtures');

const TEAM_IDS = new Set(IPL_TEAMS.map(t => t.id));

test('every match id is unique, across seasons and test fixtures', () => {
  // Results, tosses and season points are stored by match id, so a repeated id would mix seasons.
  const ids = [...MATCH_SCHEDULE, ...TEST_PLAYOFF_MATCHES].map(m => m.id);
  assert.equal(new Set(ids).size, ids.length, `repeated ids: ${ids.filter((id, i) => ids.indexOf(id) !== i).join(', ')}`);
});

test('every fixture has a valid date and two different known teams', () => {
  for (const m of [...MATCH_SCHEDULE, ...TEST_PLAYOFF_MATCHES]) {
    assert.match(m.date, /^\d{4}-\d{2}-\d{2}$/, m.id);
    assert.ok(TEAM_IDS.has(m.team1) && TEAM_IDS.has(m.team2) && m.team1 !== m.team2, m.id);
  }
});

test('new games belong to the latest season in the schedule', () => {
  assert.equal(CURRENT_SEASON, MATCH_SCHEDULE.map(m => m.date.slice(0, 4)).sort().pop());
  assert.match(CURRENT_SEASON, /^\d{4}$/);
});
