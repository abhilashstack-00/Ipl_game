// Season picks scoring: turns finished matches into points for every squad, once per match.
//
// Runs whenever someone opens the Season page or the leaderboard (both are cheap reads when there
// is nothing new). Each match is scored inside one transaction, and season_scored_matches has the
// match as its primary key, so two requests arriving together can't score a match twice.
// A match is scored with the squads in force on its match day, so later changes never alter
// points already earned.

const rules = require('./seasonRules');

function createSeasonScorer(db) {
  const scoredSql = db.prepare('SELECT match_id, kind FROM season_scored_matches WHERE season = ?');
  // Every entry's squad in force on a date: their latest version that took effect by then.
  const squadsOnSql = db.prepare(`
    SELECT v.user_id, v.teams, v.captain, u.role FROM season_pick_versions v
    JOIN users u ON u.id = v.user_id
    WHERE v.season = ? AND v.effective_from = (
      SELECT MAX(v2.effective_from) FROM season_pick_versions v2
      WHERE v2.user_id = v.user_id AND v2.season = v.season AND v2.effective_from <= ?
    )
  `);
  const markSql = db.prepare('INSERT OR IGNORE INTO season_scored_matches (season, match_id, kind, entries) VALUES (?, ?, ?, ?)');
  const pointsSql = db.prepare(`
    INSERT OR IGNORE INTO season_match_points (season, user_id, match_id, kind, points, parts) VALUES (?, ?, ?, ?, ?, ?)
  `);

  const squadsOn = (season, date) => squadsOnSql.all(season, date).map(r => ({
    userId: r.user_id,
    role: r.role,
    teams: r.teams.split(','),
    captain: r.captain,
  }));

  // kind 'result': win / no result / underdog points. kind 'toss': toss points.
  const scoreMatch = db.transaction((season, match, kind) => {
    const squads = squadsOn(season, match.date);
    // Only ranked players count towards how popular a team is (not guests or admins).
    const ranked = squads.filter(s => s.role === 'player');
    if (markSql.run(season, match.id, kind, ranked.length).changes === 0) return 0; // already scored
    const underdogs = kind === 'result' ? rules.underdogTeams(ranked, [match.team1, match.team2]) : null;
    let rows = 0;
    for (const squad of squads) {
      if (!squad.teams.includes(match.team1) && !squad.teams.includes(match.team2)) continue;
      const { points, parts } = kind === 'result'
        ? rules.squadMatchPoints(squad, match, { underdogs })
        : rules.squadTossPoints(squad, match);
      // A lost match is kept too (0 points), so the Season page can show it.
      if (kind === 'toss' && points === 0) continue;
      rows += pointsSql.run(season, squad.userId, match.id, kind, points, JSON.stringify(parts)).changes;
    }
    return rows;
  });

  // Scores every finished match of the season up to `today` that hasn't been scored yet.
  // schedule: the trusted schedule (results and tosses from trusted sources only).
  // outcomeOf(match) -> { winnerTeamId, isDraw } | null.
  function scoreSeason({ schedule, info, outcomeOf, tossOn }) {
    if (!info.year) return 0;
    const done = new Set(scoredSql.all(info.year).map(r => `${r.kind}:${r.match_id}`));
    let scored = 0;
    for (const m of schedule) {
      if (!rules.isDate(m.date) || !m.date.startsWith(info.year) || m.date > info.today) continue;
      const outcome = outcomeOf(m);
      if (outcome && !done.has(`result:${m.id}`)) {
        const winnerOk = outcome.isDraw || outcome.winnerTeamId === m.team1 || outcome.winnerTeamId === m.team2;
        if (winnerOk) {
          const result = outcome.isDraw ? { isDraw: true } : { winner: outcome.winnerTeamId };
          scoreMatch(info.year, { ...m, result }, 'result');
          scored += 1;
        }
      }
      if (tossOn && m.tossWinner && !done.has(`toss:${m.id}`)) {
        scoreMatch(info.year, m, 'toss');
        scored += 1;
      }
    }
    return scored;
  }

  return { scoreSeason, squadsOn };
}

module.exports = { createSeasonScorer };
