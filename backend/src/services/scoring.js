// Points rules shared by the auction game and season picks. Pure functions, no database.
//
// Rules version 1 (games created before Phase 5): every match is worth 2 for a win, 1 each for
// no result, and there are no bonuses. Version 2 adds:
//   - points by stage: league 2 / 1, playoffs (Qualifier 1, Eliminator, Qualifier 2) 4 / 2, final 6 / 3;
//   - home team: +1 extra whenever it wins, +3 once when it reaches the playoffs;
//   - toss: +1 to whoever plays the team that wins the toss (only while TOSS_POINTS is on).
// A game keeps the version it started with, so a finished game's score never changes.

const RULES_VERSION = 2;

const STAGES = ['league', 'qualifier1', 'eliminator', 'qualifier2', 'final'];
const PLAYOFF_STAGES = new Set(['qualifier1', 'eliminator', 'qualifier2']);
// The two matches that decide the top four: a team in either has reached the playoffs.
const FIRST_PLAYOFF_STAGES = new Set(['qualifier1', 'eliminator']);

const STAGE_POINTS = {
  league: { win: 2, noResult: 1 },
  playoff: { win: 4, noResult: 2 },
  final: { win: 6, noResult: 3 },
};
const HOME_WIN_BONUS = 1;
const HOME_PLAYOFF_BONUS = 3;
const TOSS_POINTS = 1;

const isStage = (v) => typeof v === 'string' && STAGES.includes(v);

function stageGroup(stage) {
  if (stage === 'final') return 'final';
  if (PLAYOFF_STAGES.has(stage)) return 'playoff';
  return 'league';
}

// Points for the winner of a match, and for each side when there is no result.
function matchPoints(stage, rulesVersion = RULES_VERSION) {
  if (rulesVersion < 2) return { ...STAGE_POINTS.league };
  return { ...STAGE_POINTS[stageGroup(stage)] };
}

// The stage from a match name in the live feed, e.g.
// "Gujarat Titans vs Mumbai Indians, Eliminator, Indian Premier League 2026". null when it isn't a playoff.
function stageFromName(name) {
  const text = String(name || '').toLowerCase();
  if (/\bqualifier\s*-?\s*1\b/.test(text)) return 'qualifier1';
  if (/\bqualifier\s*-?\s*2\b/.test(text)) return 'qualifier2';
  if (/\beliminator\b/.test(text)) return 'eliminator';
  if (/\bfinal\b/.test(text) && !/\b(semi|quarter)[\s-]*final\b/.test(text)) return 'final';
  return null;
}

// The toss winner's name from an in-play status like "Mumbai Indians won the toss and elected to bat".
function tossWinnerNameFromStatus(status) {
  const m = /^(.+?)\s+(?:have\s+|has\s+)?won the toss\b/i.exec(String(status || '').trim());
  return m ? m[1].trim() : null;
}

// Teams that have reached the playoffs: every team in a Qualifier 1 or Eliminator fixture.
function playoffTeams(schedule) {
  const teams = new Set();
  for (const m of schedule || []) {
    if (!FIRST_PLAYOFF_STAGES.has(m.stage)) continue;
    if (m.team1) teams.add(m.team1);
    if (m.team2) teams.add(m.team2);
  }
  return teams;
}

module.exports = {
  RULES_VERSION,
  STAGES,
  STAGE_POINTS,
  HOME_WIN_BONUS,
  HOME_PLAYOFF_BONUS,
  TOSS_POINTS,
  isStage,
  stageGroup,
  matchPoints,
  stageFromName,
  tossWinnerNameFromStatus,
  playoffTeams,
};
