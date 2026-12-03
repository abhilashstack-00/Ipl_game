// Small helpers for reading match data from GET /game/matches/:sessionId.
// The server decides results and points; these only describe them for the UI.

export const todayUtc = () => new Date().toISOString().slice(0, 10)

export function formatDate(iso) {
  if (!iso) return ''
  const d = new Date(`${iso}T12:00:00Z`)
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

// Which player effectively plays each side in this game.
// When one player owns both teams, the owner picks a side and the opponent gets the other.
export function sideOwners(match) {
  const t1 = match.team1Owner?.userId || null
  const t2 = match.team2Owner?.userId || null
  if (t1 && t2 && t1 === t2) {
    const c = match.matchChoice
    if (!c) return { [match.team1]: null, [match.team2]: null, needsChoice: true, owner: t1 }
    const other = c.chosenTeamId === match.team1 ? match.team2 : match.team1
    return { [c.chosenTeamId]: c.chosenUserId, [other]: c.opponentUserId, needsChoice: false, owner: t1 }
  }
  return { [match.team1]: t1, [match.team2]: t2, needsChoice: false, owner: null }
}

// Only matches where both teams are owned count for points.
export function counts(match) {
  return !!(match.isContest || match.bothSameUser)
}

export function matchState(match) {
  if (match.processed || match.result) return 'done'
  const today = todayUtc()
  if (match.date === today) return 'today'
  if (match.date < today) return 'awaiting'
  return 'upcoming'
}

const STAGE_LABELS = { qualifier1: 'Qualifier 1', eliminator: 'Eliminator', qualifier2: 'Qualifier 2', final: 'Final' }

// "Qualifier 1", "Final" and so on; null for a league match.
export function stageLabel(match) {
  return STAGE_LABELS[match?.stage] || null
}

// What a win is worth in this match (the server decides; this only describes it).
export function winPoints(match, rulesVersion = 1) {
  if (rulesVersion < 2) return 2
  if (match?.stage === 'final') return 6
  return STAGE_LABELS[match?.stage] ? 4 : 2
}

// Points each player got from a processed match, from this player's point of view, as sent by
// the server (the result plus that match's toss and home-team bonuses), and how it went for you.
export function pointsForMatch(match, myId) {
  if (!match.processed || !match.result) return null
  const owners = sideOwners(match)
  const winnerUser = match.result.isDraw ? null : owners[match.result.winner]
  if (!match.result.isDraw && !winnerUser) return null
  const outcome = match.result.isDraw ? 'drawn' : winnerUser === myId ? 'won' : 'lost'
  if (!match.points) {
    // Older server: 2 for a win, 1 each for no result.
    if (outcome === 'drawn') return { me: 1, them: 1, outcome }
    return outcome === 'won' ? { me: 2, them: 0, outcome } : { me: 0, them: 2, outcome }
  }
  let me = 0
  let them = 0
  for (const [userId, n] of Object.entries(match.points)) {
    if (userId === myId) me += n
    else them += n
  }
  return { me, them, outcome }
}

// This game's score, worked out from this game's processed matches plus the bonuses that aren't
// tied to one match (a home team reaching the playoffs). It adds up to the server's score.
export function sessionScore(matches, myId, bonuses = []) {
  const s = { me: 0, them: 0, won: 0, lost: 0, drawn: 0, played: 0 }
  for (const m of matches || []) {
    const p = pointsForMatch(m, myId)
    if (!p) continue
    s.me += p.me
    s.them += p.them
    s.played += 1
    if (p.outcome === 'won') s.won += 1
    else if (p.outcome === 'lost') s.lost += 1
    else s.drawn += 1
  }
  for (const b of bonuses || []) {
    if (b.kind !== 'home-playoffs') continue
    if (b.userId === myId) s.me += b.points
    else s.them += b.points
  }
  return s
}

// The owner can pick (or change) a side until match day starts (UTC); the server enforces this too.
export function canPickSide(match, myId) {
  return !!(match.bothSameUser && match.team1Owner?.userId === myId && !match.processed && match.date > todayUtc())
}
