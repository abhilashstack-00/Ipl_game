// Season picks: one squad of 4 teams for the whole IPL season, scored from real results, plus
// matchday predictions, with a leaderboard of everyone who opts in. The rules are in
// services/seasonRules.js and services/predictionRules.js.
//
// Same security rules as the game routes: identity only from the JWT, bodies limited with
// allowFields, results only from the trusted schedule, multi-step writes in a transaction.
const express = require('express');

const db = require('../db/database');
const { IPL_TEAMS } = require('../db/iplData');
const { authMiddleware } = require('../middleware/auth');
const { isReservedUsername } = require('../services/guests');
const rules = require('../services/seasonRules');
const predictionRules = require('../services/predictionRules');
const { createSeasonScorer } = require('../services/seasonScoring');
const game = require('./game');

const router = express.Router();
const { allowFields, getTrustedSchedule, extractOutcome, requireTestHelper, TOSS_POINTS_ON } = game;
const TEAMS_BY_ID = new Map(IPL_TEAMS.map(t => [t.id, t]));
const scorer = createSeasonScorer(db);
const LEADERBOARD_SIZE = 100;

// Tests can move "today" (POST /debug/today) to check the lock, the weekly swap and scoring out of
// season. Only possible with ALLOW_TEST_HELPER=true, which is never on in production.
let testToday = null;
const seasonToday = () => testToday || new Date().toISOString().slice(0, 10);

// The trusted schedule, where we are in the season, and any newly finished matches scored.
async function loadSeason() {
  const schedule = await getTrustedSchedule();
  const info = rules.seasonInfo(schedule, seasonToday());
  scorer.scoreSeason({ schedule, info, outcomeOf: extractOutcome, tossOn: TOSS_POINTS_ON });
  return { schedule, info };
}

// This season's matches in play order (date, then id).
function seasonMatches(schedule, info) {
  if (!info.year) return [];
  return schedule
    .filter(m => rules.isDate(m.date) && m.date.startsWith(info.year))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

// Trusted outcomes of the season's matches played up to today: matchId -> { winner } | { isDraw }.
function outcomesOf(matches, info) {
  const outcomes = new Map();
  for (const m of matches) {
    if (m.date > info.today) continue;
    const o = extractOutcome(m);
    if (o?.isDraw) outcomes.set(m.id, { isDraw: true });
    else if (o && (o.winnerTeamId === m.team1 || o.winnerTeamId === m.team2)) outcomes.set(m.id, { winner: o.winnerTeamId });
  }
  return outcomes;
}

function predictionsOf(userId, season, matchesById) {
  return db.prepare('SELECT match_id, team_id FROM predictions WHERE user_id = ? AND season = ?').all(userId, season)
    .filter(r => matchesById.has(r.match_id))
    .map(r => ({ matchId: r.match_id, date: matchesById.get(r.match_id).date, teamId: r.team_id }));
}

// Prediction totals for every player, worked out again only when the set of results changes.
// New predictions can only be for matches not played yet, so they never change a total until
// that match's result arrives, which changes the key.
let predictionCache = { key: null, totals: new Map() };
function predictionTotals(season, matches, outcomes) {
  const key = `${season}|${[...outcomes].map(([id, o]) => `${id}=${o.isDraw ? '-' : o.winner}`).join(',')}`;
  if (predictionCache.key === key) return predictionCache.totals;
  const byId = new Map(matches.map(m => [m.id, m]));
  const perUser = new Map();
  for (const r of db.prepare('SELECT user_id, match_id, team_id FROM predictions WHERE season = ?').all(season)) {
    if (!outcomes.has(r.match_id) || !byId.has(r.match_id)) continue;
    if (!perUser.has(r.user_id)) perUser.set(r.user_id, []);
    perUser.get(r.user_id).push({ matchId: r.match_id, date: byId.get(r.match_id).date, teamId: r.team_id });
  }
  const totals = new Map();
  for (const [userId, preds] of perUser) totals.set(userId, predictionRules.scorePredictions(preds, outcomes).total);
  predictionCache = { key, totals };
  return totals;
}

// The predictions page for one player: every match of the season with their pick, and totals.
function predictionsState(user, schedule, info) {
  const matches = seasonMatches(schedule, info);
  const byId = new Map(matches.map(m => [m.id, m]));
  const outcomes = outcomesOf(matches, info);
  const mine = info.year ? predictionsOf(user.id, info.year, byId) : [];
  const scored = predictionRules.scorePredictions(mine, outcomes);
  const pickOf = new Map(mine.map(p => [p.matchId, p.teamId]));
  // The match to feature: one still being played today, else the next one you can still predict.
  const featured = matches.find(m => m.date === info.today && !outcomes.has(m.id))
    || matches.find(m => predictionRules.isOpen(m, info.today))
    || null;
  return {
    season: { year: info.year, phase: info.phase, today: info.today },
    rules: { correct: predictionRules.CORRECT_POINTS, streakLength: predictionRules.STREAK_LENGTH, streakBonus: predictionRules.STREAK_BONUS },
    points: { total: scored.total, correct: scored.correct, wrong: scored.wrong, streak: scored.streak, best: scored.best },
    featuredId: featured ? featured.id : null,
    matches: matches.map(m => {
      const s = scored.perMatch.get(m.id);
      return {
        id: m.id,
        date: m.date,
        team1: m.team1,
        team2: m.team2,
        stage: m.stage,
        venue: m.venue || null,
        open: predictionRules.isOpen(m, info.today),
        pick: pickOf.get(m.id) || null,
        result: outcomes.get(m.id) || null,
        status: s ? s.status : null,
        points: s ? s.points : 0,
      };
    }),
  };
}

function versionsOf(userId, season) {
  return db.prepare(`
    SELECT effective_from, teams, captain FROM season_pick_versions WHERE user_id = ? AND season = ? ORDER BY effective_from
  `).all(userId, season).map(r => ({ effectiveFrom: r.effective_from, teams: r.teams.split(','), captain: r.captain }));
}

// Why picks can't be changed right now, or null when they can.
function picksClosedReason(info) {
  if (info.phase === 'off') return 'Picks open when the fixtures are out.';
  if (info.phase === 'over' || rules.effectiveFrom(info.today) > info.lastDate) {
    return `The ${info.year} season has no match days left. Picks open when the ${Number(info.year) + 1} fixtures are out.`;
  }
  return null;
}

// Everything the Season page needs for one player.
function seasonState(user, schedule, info) {
  const season = info.year;
  const tomorrow = rules.effectiveFrom(info.today);
  const versions = season ? versionsOf(user.id, season) : [];
  const latest = versions.length ? versions[versions.length - 1] : null;
  const inForce = rules.squadOn(versions, info.today);
  const swaps = latest ? rules.swapCheck(versions, tomorrow, info.firstDate, latest.teams) : { free: true };

  const rows = season ? db.prepare(`
    SELECT match_id, kind, points, parts FROM season_match_points WHERE season = ? AND user_id = ?
  `).all(season, user.id) : [];
  const byMatch = new Map();
  for (const r of rows) {
    const entry = byMatch.get(r.match_id) || { points: 0, parts: [] };
    entry.points += r.points;
    entry.parts.push(...JSON.parse(r.parts));
    byMatch.set(r.match_id, entry);
  }
  const matchesById = new Map(schedule.map(m => [m.id, m]));
  const scored = [...byMatch.entries()]
    .filter(([id]) => matchesById.has(id))
    .map(([id, e]) => {
      const m = matchesById.get(id);
      return { matchId: id, date: m.date, team1: m.team1, team2: m.team2, stage: m.stage, points: e.points, parts: e.parts };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.matchId.localeCompare(a.matchId));
  const total = rows.reduce((sum, r) => sum + r.points, 0);

  // How popular each team is in squads in force today, shown once there are enough entries to
  // make underdogs possible (and to not give away any one player's picks).
  let popularity = null;
  if (season) {
    const ranked = scorer.squadsOn(season, info.today).filter(s => s.role === 'player');
    if (ranked.length >= rules.UNDERDOG_MIN_ENTRIES) {
      popularity = Object.fromEntries(IPL_TEAMS.map(t => [t.id, ranked.filter(s => s.teams.includes(t.id)).length / ranked.length]));
    }
  }

  const profile = db.prepare('SELECT display_name, show_on_leaderboard FROM users WHERE id = ?').get(user.id);
  const nextMatch = schedule
    .filter(m => rules.isDate(m.date) && m.date >= tomorrow && m.date.startsWith(season || ''))
    .sort((a, b) => a.date.localeCompare(b.date))[0] || null;

  return {
    season: {
      year: season,
      phase: info.phase,
      firstDate: info.firstDate,
      lastDate: info.lastDate,
      today: info.today,
      changesCountFrom: tomorrow,
      nextMatchDate: nextMatch ? nextMatch.date : null,
      closedReason: picksClosedReason(info),
    },
    rules: {
      squadSize: rules.SQUAD_SIZE,
      budget: rules.BUDGET,
      swapsPerWeek: rules.SWAPS_PER_WEEK,
      underdogShare: rules.UNDERDOG_SHARE,
      underdogMinEntries: rules.UNDERDOG_MIN_ENTRIES,
      tossPoints: TOSS_POINTS_ON,
    },
    squad: latest,
    inForce,
    pending: Boolean(latest && latest.effectiveFrom > info.today),
    // baseline: the squad this week's swaps are counted from, so the page can count them as you pick.
    swaps: swaps.free ? { free: true } : { free: false, used: swaps.used, left: swaps.left, weekOf: rules.weekStart(tomorrow), baseline: swaps.baseline.teams },
    points: { total, matches: scored.slice(0, 50) },
    popularity,
    profile: {
      displayName: profile?.display_name || null,
      showOnLeaderboard: Boolean(profile?.show_on_leaderboard),
      canBeListed: user.role === 'player',
    },
  };
}

// GET /api/season/me
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const { schedule, info } = await loadSeason();
    res.json(seasonState(req.user, schedule, info));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Saves a squad for tomorrow onwards. Saving again the same day replaces it.
const savePicksTx = db.transaction((userId, info, teams, captain) => {
  const season = info.year;
  const eff = rules.effectiveFrom(info.today);
  const versions = versionsOf(userId, season);
  const check = rules.swapCheck(versions, eff, info.firstDate, teams);
  if (!check.free && check.used > rules.SWAPS_PER_WEEK) {
    return { error: `That's ${check.used} team swaps. You can swap ${rules.SWAPS_PER_WEEK} team a week (Monday to Sunday, UTC).` };
  }
  db.prepare(`
    INSERT INTO season_pick_versions (user_id, season, effective_from, teams, captain) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, season, effective_from) DO UPDATE SET teams = excluded.teams, captain = excluded.captain, saved_at = strftime('%s','now')
  `).run(userId, season, eff, [...teams].sort().join(','), captain);
  return { ok: true };
});

// POST /api/season/picks { teams: [4 team ids], captain }
router.post('/picks', authMiddleware, allowFields(['teams', 'captain']), async (req, res) => {
  try {
    const { teams, captain } = req.body;
    const problem = rules.squadError(teams, captain, TEAMS_BY_ID);
    if (problem) return res.status(400).json({ error: problem });
    const { schedule, info } = await loadSeason();
    const closed = picksClosedReason(info);
    if (closed) return res.status(409).json({ error: closed });
    const result = savePicksTx(req.user.id, info, teams, captain);
    if (result.error) return res.status(409).json({ error: result.error });
    res.json(seasonState(req.user, schedule, info));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const NAME_RE = /^[A-Za-z0-9 _.-]+$/;
function cleanDisplayName(value) {
  if (value === null) return { name: null };
  if (typeof value !== 'string') return { error: 'Enter a leaderboard name' };
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 20) return { error: 'Use 3 to 20 characters' };
  if (!NAME_RE.test(name) || !/[A-Za-z]/.test(name)) return { error: 'Use letters, numbers, spaces, dots, dashes or underscores, with at least one letter' };
  if (isReservedUsername(name)) return { error: 'That name is reserved' };
  return { name };
}

// POST /api/season/profile { displayName?, showOnLeaderboard? }
// The leaderboard shows this name, never the login name.
router.post('/profile', authMiddleware, allowFields(['displayName', 'showOnLeaderboard']), (req, res) => {
  try {
    if (req.user.role === 'guest') return res.status(403).json({ error: 'Create an account to join the leaderboard.' });
    if (req.user.role !== 'player') return res.status(403).json({ error: 'Admin accounts are not listed on the leaderboard.' });
    const { displayName, showOnLeaderboard } = req.body;
    if (displayName === undefined && showOnLeaderboard === undefined) return res.status(400).json({ error: 'Nothing to change' });
    if (showOnLeaderboard !== undefined && typeof showOnLeaderboard !== 'boolean') return res.status(400).json({ error: 'showOnLeaderboard must be true or false' });

    const current = db.prepare('SELECT username, display_name, show_on_leaderboard FROM users WHERE id = ?').get(req.user.id);
    let name = current.display_name;
    if (displayName !== undefined) {
      const cleaned = cleanDisplayName(displayName);
      if (cleaned.error) return res.status(400).json({ error: cleaned.error });
      name = cleaned.name;
    }
    if (name && name.toLowerCase() === current.username.toLowerCase()) {
      return res.status(400).json({ error: 'Pick a name that is different from your login name, so your login name stays private.' });
    }
    if (name) {
      const taken = db.prepare(`
        SELECT 1 FROM users WHERE id != ? AND (username = ? COLLATE NOCASE OR display_name = ? COLLATE NOCASE)
      `).get(req.user.id, name, name);
      if (taken) return res.status(409).json({ error: 'That name is taken' });
    }
    const show = name ? (showOnLeaderboard ?? Boolean(current.show_on_leaderboard)) : false;
    if (showOnLeaderboard === true && !name) return res.status(400).json({ error: 'Choose a leaderboard name first' });

    try {
      db.prepare('UPDATE users SET display_name = ?, show_on_leaderboard = ? WHERE id = ?').run(name, show ? 1 : 0, req.user.id);
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) return res.status(409).json({ error: 'That name is taken' });
      throw err;
    }
    res.json({ profile: { displayName: name, showOnLeaderboard: show, canBeListed: true } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/season/predictions
router.get('/predictions', authMiddleware, async (req, res) => {
  try {
    const { schedule, info } = await loadSeason();
    res.json(predictionsState(req.user, schedule, info));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/season/predictions { matchId, teamId } - teamId null removes the prediction.
// Open until 00:00 UTC on match day; after that the pick is fixed.
router.post('/predictions', authMiddleware, allowFields(['matchId', 'teamId']), async (req, res) => {
  try {
    const { matchId, teamId } = req.body;
    if (typeof matchId !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(matchId)) return res.status(400).json({ error: 'Invalid matchId' });
    if (teamId !== null && typeof teamId !== 'string') return res.status(400).json({ error: 'Invalid team' });
    const { schedule, info } = await loadSeason();
    const match = seasonMatches(schedule, info).find(m => m.id === matchId);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (teamId !== null && teamId !== match.team1 && teamId !== match.team2) return res.status(400).json({ error: 'Pick one of the two teams in this match' });
    if (!predictionRules.isOpen(match, info.today)) return res.status(409).json({ error: 'Predictions for this match closed at 00:00 UTC on match day.' });
    if (teamId === null) {
      db.prepare('DELETE FROM predictions WHERE user_id = ? AND match_id = ?').run(req.user.id, matchId);
    } else {
      db.prepare(`
        INSERT INTO predictions (user_id, season, match_id, team_id) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, match_id) DO UPDATE SET team_id = excluded.team_id, saved_at = strftime('%s','now')
      `).run(req.user.id, info.year, matchId, teamId);
    }
    res.json(predictionsState(req.user, schedule, info));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/season/leaderboard?by=total|picks|predictions
// Ranked players who opted in, by display name only (no ids, no login names). Admins, the
// computer and guests are never listed. Each entry has season picks points, prediction points
// and both added up; `by` chooses which one ranks the list (default: total). Equal points share
// a rank (1, 2, 2, 4).
const LEADERBOARD_VIEWS = ['total', 'picks', 'predictions'];
router.get('/leaderboard', authMiddleware, async (req, res) => {
  try {
    const by = req.query.by === undefined ? 'total' : req.query.by;
    if (!LEADERBOARD_VIEWS.includes(by)) return res.status(400).json({ error: 'by must be total, picks or predictions' });
    const { schedule, info } = await loadSeason();
    if (!info.year) return res.json({ season: { year: null, phase: info.phase }, by, entries: [], listed: 0, me: null });
    const matches = seasonMatches(schedule, info);
    const predicted = predictionTotals(info.year, matches, outcomesOf(matches, info));
    const picksTotals = new Map(db.prepare('SELECT user_id, SUM(points) AS points FROM season_match_points WHERE season = ? GROUP BY user_id')
      .all(info.year).map(r => [r.user_id, r.points]));
    const score = (userId) => {
      const picks = picksTotals.get(userId) || 0;
      const predictions = predicted.get(userId) || 0;
      return { picks, predictions, total: picks + predictions };
    };
    const rows = db.prepare(`
      SELECT u.id, u.display_name AS name FROM users u
      WHERE u.role = 'player' AND u.show_on_leaderboard = 1 AND u.display_name IS NOT NULL
        AND (EXISTS (SELECT 1 FROM season_pick_versions v WHERE v.user_id = u.id AND v.season = ?)
          OR EXISTS (SELECT 1 FROM predictions p WHERE p.user_id = u.id AND p.season = ?))
    `).all(info.year, info.year)
      .map(r => ({ ...r, ...score(r.id) }))
      .sort((a, b) => b[by] - a[by] || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    let rank = 0;
    const ranked = rows.map((r, i) => {
      if (i === 0 || r[by] !== rows[i - 1][by]) rank = i + 1;
      return { rank, name: r.name, points: r[by], picks: r.picks, predictions: r.predictions, total: r.total, isMe: r.id === req.user.id };
    });
    const mine = ranked.find(r => r.isMe);
    const myScore = score(req.user.id);
    res.json({
      season: { year: info.year, phase: info.phase },
      by,
      entries: ranked.slice(0, LEADERBOARD_SIZE),
      listed: ranked.length,
      me: { listed: Boolean(mine), rank: mine ? mine.rank : null, points: myScore[by], ...myScore },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/season/debug/today { date: 'YYYY-MM-DD' | null } - test-only
// Moving the clock back could leave matches scored "before" squads that now exist, which can't
// happen in real time, so scoring starts again from scratch at the new date.
router.post('/debug/today', authMiddleware, requireTestHelper, allowFields(['date']), (req, res) => {
  const { date } = req.body;
  if (date !== null && !rules.isDate(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD or null' });
  testToday = date;
  db.transaction(() => {
    db.prepare('DELETE FROM season_match_points').run();
    db.prepare('DELETE FROM season_scored_matches').run();
  })();
  res.json({ today: seasonToday() });
});

module.exports = router;
