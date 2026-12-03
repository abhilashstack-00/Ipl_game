// Test-only playoff fixtures. The static 2026 schedule has league matches only, so these let the
// security harness check playoff, final, home-team and toss points out of season.
// Added to the schedule only when ALLOW_TEST_HELPER=true and TEST_PLAYOFFS=true (see liveScores.js);
// never on the live site.
const TEST_PLAYOFF_MATCHES = [
  { id: 'test_q1', team1: 'csk', team2: 'mi', date: '2026-05-26', venue: 'Test ground', stage: 'qualifier1', tossWinner: 'csk', result: { winner: 'mi', method: 'normal' } },
  { id: 'test_el', team1: 'rcb', team2: 'kkr', date: '2026-05-27', venue: 'Test ground', stage: 'eliminator', tossWinner: 'rcb', result: { winner: 'kkr', method: 'normal' } },
  { id: 'test_q2', team1: 'csk', team2: 'kkr', date: '2026-05-29', venue: 'Test ground', stage: 'qualifier2', tossWinner: 'kkr', result: { isDraw: true, method: 'no-result' } },
  { id: 'test_final', team1: 'mi', team2: 'csk', date: '2026-05-31', venue: 'Test ground', stage: 'final', tossWinner: 'mi', result: { winner: 'csk', method: 'normal' } },
];

module.exports = { TEST_PLAYOFF_MATCHES };
