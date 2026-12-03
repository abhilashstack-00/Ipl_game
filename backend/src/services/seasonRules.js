// Season picks: the rules, as pure functions (no database), so they can be unit tested.
//
// Each player picks 4 different teams that fit in 60 credits (the teams' guide prices) and names
// one of them captain. Their teams earn points from every real match for the whole season:
//   - a win or no result scores the same as in a game (services/scoring.js: more in the playoffs
//     and the final); the captain's points are doubled;
//   - underdog bonus: +1 when a team that fewer than 20% of entries picked wins (only once there
//     are at least 10 entries, so a handful of players can't make every team an underdog);
//   - toss: +1 for each picked team that wins the toss (only while TOSS_POINTS is on; not doubled).
//
// Dates are 'YYYY-MM-DD' strings in UTC, the same as the match schedule.
//   - Lock: a change saved today counts from tomorrow's matches (00:00 UTC on the match day).
//   - Changes: unlimited before the first match day. After that, one team swap per week
//     (Monday to Sunday, UTC), counted in the week the change takes effect. Changing the captain
//     is not a swap.

const scoring = require('./scoring');

const SQUAD_SIZE = 4;
const BUDGET = 60;
const SWAPS_PER_WEEK = 1;
const UNDERDOG_SHARE = 0.2;
const UNDERDOG_MIN_ENTRIES = 10;
const UNDERDOG_BONUS = 1;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The Monday that starts the week a date falls in.
function weekStart(date) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((day + 6) % 7));
}

// The first match day a change saved today counts for.
const effectiveFrom = (today) => addDays(today, 1);

// Which season the schedule is for, and where we are in it.
//   'pre'  before the first match day: picks open, unlimited changes
//   'live' from the first match day to the last: one swap a week
//   'over' after the last match day: picks closed until the next fixtures are out
//   'off'  no fixtures at all
function seasonInfo(schedule, today) {
  const dates = (schedule || []).map(m => m.date).filter(isDate).sort();
  if (!dates.length) return { year: null, phase: 'off', firstDate: null, lastDate: null, today };
  const year = dates[dates.length - 1].slice(0, 4);
  const ofYear = dates.filter(d => d.startsWith(year));
  const firstDate = ofYear[0];
  const lastDate = ofYear[ofYear.length - 1];
  let phase = 'live';
  if (today < firstDate) phase = 'pre';
  else if (today > lastDate) phase = 'over';
  return { year, phase, firstDate, lastDate, today };
}

// Checks a squad. Returns an error message, or null when it's fine.
// teamsById: Map of team id -> { basePrice }.
function squadError(teams, captain, teamsById) {
  if (!Array.isArray(teams) || teams.length !== SQUAD_SIZE) return `Pick exactly ${SQUAD_SIZE} teams`;
  if (!teams.every(t => typeof t === 'string' && teamsById.has(t))) return 'Unknown team';
  if (new Set(teams).size !== teams.length) return `Pick ${SQUAD_SIZE} different teams`;
  if (typeof captain !== 'string' || !teams.includes(captain)) return 'Your captain must be one of your teams';
  const cost = teams.reduce((sum, t) => sum + teamsById.get(t).basePrice, 0);
  if (cost > BUDGET) return `These teams cost ${cost} credits. The limit is ${BUDGET}.`;
  return null;
}

// The squad in force on a date: the latest version that took effect on or before it.
// versions: [{ effectiveFrom, teams: [...], captain }] in any order.
function squadOn(versions, date) {
  let found = null;
  for (const v of versions || []) {
    if (v.effectiveFrom <= date && (!found || v.effectiveFrom > found.effectiveFrom)) found = v;
  }
  return found;
}

// How many swaps a change taking effect on `eff` would use, measured against the squad at the
// start of that week. The first squad of a player who joins mid-season counts as their start.
// Returns { free: true } before the season, or for a first entry; otherwise
// { free: false, baseline, used, left } where `used` counts teams in `teams` not in the baseline.
function swapCheck(versions, eff, firstDate, teams) {
  if (!firstDate || eff <= firstDate) return { free: true };
  const earlier = (versions || []).filter(v => v.effectiveFrom < eff).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (!earlier.length) return { free: true };
  // Changes that took effect on the first match day were made before the season: they set the
  // starting squad for week one.
  const cutoff = [weekStart(eff), addDays(firstDate, 1)].sort()[1];
  const before = earlier.filter(v => v.effectiveFrom < cutoff);
  const baseline = before.length ? before[before.length - 1] : earlier[0];
  const used = teams ? teams.filter(t => !baseline.teams.includes(t)).length : 0;
  return { free: false, baseline, used, left: Math.max(0, SWAPS_PER_WEEK - used) };
}

// Teams that count as underdogs for a match: picked by fewer than 20% of entries.
// squads: the squads in force on the match day of every ranked entry.
function underdogTeams(squads, teamIds) {
  const entries = squads.length;
  const result = new Set();
  if (entries < UNDERDOG_MIN_ENTRIES) return result;
  for (const id of teamIds) {
    const picks = squads.filter(s => s.teams.includes(id)).length;
    if (picks / entries < UNDERDOG_SHARE) result.add(id);
  }
  return result;
}

// Points one squad earns from one finished match.
// match: { team1, team2, stage, tossWinner, result: { winner } | { isDraw } }.
// Returns { points, parts: [{ team, kind, points }] } where kind is 'win' | 'no-result' | 'underdog' | 'toss'.
function squadMatchPoints(squad, match, { underdogs = new Set(), tossOn = false } = {}) {
  const parts = [];
  const { win, noResult } = scoring.matchPoints(match.stage);
  const isDraw = Boolean(match.result?.isDraw);
  const winner = match.result?.winner || null;
  for (const team of [match.team1, match.team2]) {
    if (!squad.teams.includes(team)) continue;
    const double = team === squad.captain ? 2 : 1;
    if (isDraw) parts.push({ team, kind: 'no-result', points: noResult * double });
    else if (team === winner) {
      parts.push({ team, kind: 'win', points: win * double });
      if (underdogs.has(team)) parts.push({ team, kind: 'underdog', points: UNDERDOG_BONUS });
    }
    if (tossOn && match.tossWinner === team) parts.push({ team, kind: 'toss', points: scoring.TOSS_POINTS });
  }
  return { points: parts.reduce((sum, p) => sum + p.points, 0), parts };
}

// Toss points for one squad: +1 if it has the team that won the toss. Scored apart from the result,
// because a toss can be entered after the result is in.
function squadTossPoints(squad, match) {
  const team = match.tossWinner;
  if (!team || (team !== match.team1 && team !== match.team2) || !squad.teams.includes(team)) return { points: 0, parts: [] };
  return { points: scoring.TOSS_POINTS, parts: [{ team, kind: 'toss', points: scoring.TOSS_POINTS }] };
}

module.exports = {
  SQUAD_SIZE,
  BUDGET,
  SWAPS_PER_WEEK,
  UNDERDOG_SHARE,
  UNDERDOG_MIN_ENTRIES,
  UNDERDOG_BONUS,
  isDate,
  addDays,
  weekStart,
  effectiveFrom,
  seasonInfo,
  squadError,
  squadOn,
  swapCheck,
  underdogTeams,
  squadMatchPoints,
  squadTossPoints,
};
