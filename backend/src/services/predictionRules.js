// Matchday predictions: the rules, as pure functions (no database), so they can be unit tested.
//
// Before a match day starts (00:00 UTC), pick which team will win each match. A correct pick is
// +1, and every 5th correct pick in a row adds +2 more (5, 10, 15 ... in a row). A wrong pick
// ends the streak. A match with no result scores nothing and leaves the streak as it was, and so
// does a match you didn't predict. Matches count in date order (then by id), whatever order the
// results arrive in, so points are worked out from all your predictions at once.

const CORRECT_POINTS = 1;
const STREAK_LENGTH = 5;
const STREAK_BONUS = 2;

// Predictions for a match close when its match day starts.
const isOpen = (match, today) => typeof match?.date === 'string' && today < match.date;

const byMatchOrder = (a, b) => a.date.localeCompare(b.date) || a.matchId.localeCompare(b.matchId);

// predictions: [{ matchId, date, teamId }]; outcomes: Map matchId -> { winner } | { isDraw }.
// Returns totals and, per predicted match, { status: 'correct' | 'wrong' | 'no-result' | 'pending', points, streak }.
function scorePredictions(predictions, outcomes) {
  let streak = 0;
  let best = 0;
  let total = 0;
  let correct = 0;
  let wrong = 0;
  const perMatch = new Map();
  for (const p of [...(predictions || [])].sort(byMatchOrder)) {
    const outcome = outcomes.get(p.matchId);
    if (!outcome) { perMatch.set(p.matchId, { status: 'pending', points: 0, streak }); continue; }
    if (outcome.isDraw) { perMatch.set(p.matchId, { status: 'no-result', points: 0, streak }); continue; }
    if (outcome.winner === p.teamId) {
      streak += 1;
      correct += 1;
      best = Math.max(best, streak);
      const points = CORRECT_POINTS + (streak % STREAK_LENGTH === 0 ? STREAK_BONUS : 0);
      total += points;
      perMatch.set(p.matchId, { status: 'correct', points, streak });
    } else {
      streak = 0;
      wrong += 1;
      perMatch.set(p.matchId, { status: 'wrong', points: 0, streak });
    }
  }
  return { total, correct, wrong, streak, best, perMatch };
}

module.exports = { CORRECT_POINTS, STREAK_LENGTH, STREAK_BONUS, isOpen, scorePredictions };
