import React, { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, Check, Crown, Trophy } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { api } from '../utils/api'
import { IPL_TEAMS, getTeam } from '../utils/iplData'
import { formatDate, stageLabel } from '../utils/matches'
import { Alert, EmptyState, PageHeader, Plates, SectionHeading, Spinner, TeamChip } from '../components/UI'

// The Season page: season picks (one squad of 4 teams for the whole IPL season), matchday
// predictions, and a leaderboard of everyone who opts in. The server checks every rule and
// works out every point; this page only shows them and helps you make valid picks.

const errorText = (err, fallback) => err.response?.data?.error || fallback
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`
const PART_TEXT = { win: 'won', 'no-result': 'no result', underdog: 'underdog win', toss: 'won the toss' }
const TABS = [['squad', 'Squad'], ['predictions', 'Predictions'], ['leaderboard', 'Leaderboard']]

// The last tab you opened, kept in this browser only. Storage can be unavailable (private mode).
function savedTab() {
  try { return TABS.some(([id]) => id === localStorage.getItem('season_tab')) ? localStorage.getItem('season_tab') : 'squad' } catch { return 'squad' }
}

function sameSquad(a, b) {
  if (!a || !b) return false
  return a.captain === b.captain && a.teams.length === b.teams.length && a.teams.every(t => b.teams.includes(t))
}

export default function SeasonPage() {
  const { user } = useAuth()
  const [data, setData] = useState(null)
  const [board, setBoard] = useState(null)
  const [preds, setPreds] = useState(null)
  const [tab, setTabState] = useState(savedTab)
  const [loadError, setLoadError] = useState('')
  const [picked, setPicked] = useState([])
  const [captain, setCaptain] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState(null)

  const load = async () => {
    try {
      const [me, lb, pr] = await Promise.all([api.get('/season/me'), api.get('/season/leaderboard'), api.get('/season/predictions')])
      setData(me.data)
      setBoard(lb.data)
      setPreds(pr.data)
      setPicked(me.data.squad?.teams || [])
      setCaptain(me.data.squad?.captain || null)
      setLoadError('')
    } catch (err) {
      setLoadError(errorText(err, 'Could not load season picks. Check your connection and try again.'))
    }
  }

  useEffect(() => { load() }, [])

  if (loadError && !data) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-6 sm:py-8">
        <PageHeader title="Season" />
        <Alert type="danger">{loadError}</Alert>
        <button className="btn-secondary mt-4" onClick={load}>Try again</button>
      </div>
    )
  }
  if (!data || !preds) {
    return <div className="flex justify-center py-24"><Spinner size="lg" label="Loading the season" /></div>
  }

  const setTab = (id) => {
    setTabState(id)
    try { localStorage.setItem('season_tab', id) } catch { /* not saved; fine */ }
  }

  const { season, rules } = data
  const open = !season.closedReason
  const cost = picked.reduce((sum, id) => sum + getTeam(id).basePrice, 0)
  const swapsNow = data.swaps.free ? 0 : picked.filter(t => !data.swaps.baseline.includes(t)).length
  const draft = { teams: picked, captain }
  const changed = !sameSquad(draft, data.squad)
  const problem = picked.length < rules.squadSize ? `Pick ${plural(rules.squadSize - picked.length, 'more team')}`
    : cost > rules.budget ? `Over the limit by ${cost - rules.budget} credits`
    : !captain ? 'Choose a captain'
    : swapsNow > rules.swapsPerWeek ? `That's ${swapsNow} swaps this week. The limit is ${rules.swapsPerWeek}.`
    : null

  const toggle = (id) => {
    setSaveMsg(null)
    if (picked.includes(id)) {
      const next = picked.filter(t => t !== id)
      setPicked(next)
      if (captain === id) setCaptain(next[0] || null)
    } else if (picked.length < rules.squadSize) {
      setPicked([...picked, id])
      if (!captain) setCaptain(id)
    }
  }

  const save = async () => {
    setSaving(true)
    setSaveMsg(null)
    try {
      const res = await api.post('/season/picks', { teams: picked, captain })
      setData(res.data)
      setPicked(res.data.squad.teams)
      setCaptain(res.data.squad.captain)
      setSaveMsg({ type: 'success', text: `Saved. Your squad counts from ${formatDate(res.data.squad.effectiveFrom)}.` })
    } catch (err) {
      setSaveMsg({ type: 'danger', text: errorText(err, 'Could not save your picks. Try again.') })
    } finally {
      setSaving(false)
    }
  }

  const reset = () => {
    setPicked(data.squad?.teams || [])
    setCaptain(data.squad?.captain || null)
    setSaveMsg(null)
  }

  const intro = season.phase === 'pre'
    ? `The ${season.year} season starts on ${formatDate(season.firstDate)}. Change your teams as often as you like until then.`
    : season.phase === 'live'
      ? `The ${season.year} season is on until ${formatDate(season.lastDate)}.`
      : null

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 sm:py-8">
      <PageHeader title="Season">
        Pick {rules.squadSize} teams for the whole IPL season and predict each match. Both score from the real results, with no opponent to wait for.
      </PageHeader>

      <div className="flex gap-1 border-b border-line mb-6" role="tablist" aria-label="Season">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            id={`tab-${id}`}
            role="tab"
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => setTab(id)}
            className={`px-3 py-2 -mb-px text-sm border-b-2 transition-colors ${
              tab === id ? 'border-accent text-ink font-medium' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'predictions' && (
        <div role="tabpanel" id="panel-predictions" aria-labelledby="tab-predictions">
          <Predictions preds={preds} setPreds={setPreds} user={user} />
        </div>
      )}
      {tab === 'leaderboard' && (
        <div role="tabpanel" id="panel-leaderboard" aria-labelledby="tab-leaderboard" className="max-w-2xl">
          <Leaderboard board={board} setBoard={setBoard} data={data} user={user} onProfile={load} />
        </div>
      )}
      {tab === 'squad' && (
        <div role="tabpanel" id="panel-squad" aria-labelledby="tab-squad">
          {!open && (
            <div className="card mb-8">
              <EmptyState icon={Trophy} title={season.phase === 'over' ? `The ${season.year} season is over` : 'Picks are closed'}>
                {season.phase === 'over' || season.phase === 'off'
                  ? `Picks open when the ${season.year ? Number(season.year) + 1 : 'next'} fixtures are out.`
                  : season.closedReason}
              </EmptyState>
            </div>
          )}

          {open && (
            <section className="card p-4 sm:p-6 mb-10" aria-labelledby="squad-heading">
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
                <h2 id="squad-heading" className="display text-2xl">Your squad</h2>
                <div className="text-sm text-ink-2">
                  <span className={cost > rules.budget ? 'text-loss font-medium' : ''}>{cost} of {rules.budget} credits</span>
                  <span className="text-muted">, {picked.length} of {rules.squadSize} teams</span>
                </div>
              </div>
              {intro && <p className="text-sm text-ink-2 mb-1">{intro}</p>}
              <p className="text-sm text-ink-2 mb-4">
                {data.swaps.free
                  ? `Changes count from ${formatDate(season.changesCountFrom)}.`
                  : `Changes count from ${formatDate(season.changesCountFrom)}. You can swap ${plural(rules.swapsPerWeek, 'team')} a week (Monday to Sunday, UTC); ${swapsNow > rules.swapsPerWeek ? 'this is too many' : `${plural(Math.max(0, rules.swapsPerWeek - swapsNow), 'swap')} left after this`}.`}
                {' '}Your captain's points are doubled.
              </p>

              <ul className="rows" aria-label="Teams">
                {IPL_TEAMS.map(t => {
                  const isPicked = picked.includes(t.id)
                  const isCaptain = captain === t.id
                  const full = !isPicked && picked.length >= rules.squadSize
                  const share = data.popularity ? Math.round(data.popularity[t.id] * 100) : null
                  return (
                    <li key={t.id} className={`flex items-center gap-3 py-2.5 ${isPicked ? '' : 'opacity-90'}`}>
                      <button
                        type="button"
                        onClick={() => toggle(t.id)}
                        disabled={full}
                        aria-pressed={isPicked}
                        className="flex items-center gap-3 flex-1 min-w-0 text-left rounded-[10px] disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${isPicked ? 'bg-primary border-primary text-on-primary' : 'border-line'}`} aria-hidden="true">
                          {isPicked && <Check size={14} />}
                        </span>
                        <TeamChip teamId={t.id} />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium truncate">{t.name}</span>
                          <span className="block text-xs text-muted">
                            {t.basePrice} credits{share !== null ? `, in ${share}% of squads` : ''}
                          </span>
                        </span>
                      </button>
                      {isPicked && (
                        <button
                          type="button"
                          onClick={() => { setCaptain(t.id); setSaveMsg(null) }}
                          aria-pressed={isCaptain}
                          aria-label={isCaptain ? `${t.name} is your captain` : `Make ${t.name} captain`}
                          className={`btn-sm flex-shrink-0 ${isCaptain ? 'btn-primary' : 'btn-ghost'}`}
                        >
                          <Crown size={14} aria-hidden="true" />
                          {/* On phones only the captain is labelled, so team names keep their room. */}
                          <span className={isCaptain ? '' : 'hidden sm:inline'}>{isCaptain ? 'Captain' : 'Make captain'}</span>
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>

              <div className="flex flex-wrap items-center gap-3 mt-4">
                <button className="btn-primary" onClick={save} disabled={saving || !changed || !!problem}>
                  {saving ? 'Saving…' : 'Save picks'}
                </button>
                {changed && data.squad && <button className="btn-ghost" onClick={reset} disabled={saving}>Undo changes</button>}
                <span className="text-sm text-muted">{changed ? problem : data.squad ? 'No changes to save.' : null}</span>
              </div>
              {saveMsg && <Alert type={saveMsg.type} className="mt-4">{saveMsg.text}</Alert>}
              {data.pending && data.inForce && !saveMsg && (
                <p className="text-sm text-ink-2 mt-4">
                  Until then, today's matches score with your earlier squad: {data.inForce.teams.map(id => getTeam(id).short).join(', ')}, captain {getTeam(data.inForce.captain).short}.
                </p>
              )}
              {user?.role === 'guest' && (
                <p className="text-sm text-ink-2 mt-4">
                  You're trying this as a guest. Your picks go when the guest account ends, and guests aren't ranked. <Link to="/register" className="text-accent underline">Create an account</Link> to keep them.
                </p>
              )}
            </section>
          )}

          <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-10">
            <Points data={data} />
            <section aria-labelledby="season-rules-heading">
              <SectionHeading id="season-rules-heading">How squad points work</SectionHeading>
              <ul className="rows text-sm text-ink-2">
                <li className="py-2.5">A win is 2 points, 4 in the playoffs and 6 in the final. No result is half that.</li>
                <li className="py-2.5">Your captain scores double.</li>
                <li className="py-2.5">
                  Underdog win: +1 when a team in fewer than {Math.round(rules.underdogShare * 100)}% of squads wins
                  (once there are at least {rules.underdogMinEntries} players).
                </li>
                {rules.tossPoints && <li className="py-2.5">Toss: +1 for each of your teams that wins the toss.</li>}
                <li className="py-2.5">A change counts from the next day's matches (00:00 UTC). Matches already played keep the squad you had that day.</li>
              </ul>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}

function Points({ data }) {
  const { points, season } = data
  return (
    <section aria-labelledby="points-heading">
      <SectionHeading id="points-heading" aside={season.year ? `${season.year} season` : null}>Your points</SectionHeading>
      <div className="flex items-center gap-3 mb-4">
        <span className="text-4xl"><Plates value={points.total} label={`${points.total} points`} flip={false} /></span>
        <span className="text-sm text-ink-2">{plural(points.matches.length, 'match')} with your teams scored</span>
      </div>
      {points.matches.length ? (
        <ul className="rows">
          {points.matches.map(m => (
            <li key={m.matchId} className="flex items-center gap-3 py-2.5">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">
                  {getTeam(m.team1).short} v {getTeam(m.team2).short}
                  {stageLabel(m) && <span className="text-accent font-normal">, {stageLabel(m)}</span>}
                </div>
                <div className="text-xs text-muted">
                  {formatDate(m.date)}
                  {m.parts.length ? `: ${m.parts.map(p => `${getTeam(p.team).short} ${PART_TEXT[p.kind]} ${p.points}`).join(', ')}` : ': your teams lost'}
                </div>
              </div>
              <span className={`score text-lg ${m.points ? 'text-ink' : 'text-muted'}`}>+{m.points}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">Points show up here after each match your teams play.</p>
      )}
    </section>
  )
}

const BOARD_VIEWS = [['total', 'Total'], ['picks', 'Squad'], ['predictions', 'Predictions']]

function Leaderboard({ board, setBoard, data, user, onProfile }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const by = board?.by || 'total'
  const entries = board?.entries || []
  const me = board?.me

  const show = async (view) => {
    if (view === by) return
    setBusy(true)
    setError('')
    try {
      const res = await api.get('/season/leaderboard', { params: { by: view } })
      setBoard(res.data)
    } catch (err) {
      setError(errorText(err, 'Could not load the leaderboard. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="board-heading">
      <h2 id="board-heading" className="sr-only">Leaderboard</h2>
      <div className="flex flex-wrap items-center gap-2 mb-4" role="group" aria-label="Rank by">
        {BOARD_VIEWS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={by === id} onClick={() => show(id)} disabled={busy}
            className={`btn-sm ${by === id ? 'btn-secondary text-ink' : 'btn-ghost'}`}>
            {label}
          </button>
        ))}
        {board?.listed ? <span className="ml-auto text-sm text-muted">{plural(board.listed, 'player')}</span> : null}
      </div>
      {error && <Alert type="danger" className="mb-4">{error}</Alert>}
      {entries.length ? (
        <ol className="rows mb-4" aria-busy={busy}>
          {entries.map(e => (
            <li key={`${e.rank}-${e.name}`} className={`flex items-center gap-3 py-2 ${e.isMe ? 'text-accent font-medium' : ''}`}>
              <span className="w-8 text-right text-sm text-muted tabular-nums">{e.rank}</span>
              <span className="flex-1 min-w-0">
                <span className="block truncate text-sm">{e.name}{e.isMe ? ' (you)' : ''}</span>
                {by === 'total' && <span className="block text-xs text-muted font-normal">Squad {e.picks}, predictions {e.predictions}</span>}
              </span>
              <span className="score text-lg tabular-nums">{e.points}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted mb-4">Nobody is listed yet. Players choose to appear here with a leaderboard name.</p>
      )}
      {me?.listed && board.listed > entries.length && (
        <p className="text-sm text-ink-2 mb-4">You're number {me.rank} with {plural(me.points, 'point')}.</p>
      )}
      {me && !me.listed && (me.picks > 0 || me.predictions > 0) && (
        <p className="text-sm text-ink-2 mb-4">You have {plural(me.total, 'point')} ({me.picks} from your squad, {me.predictions} from predictions). Add a leaderboard name to be listed.</p>
      )}
      <ProfileForm data={data} user={user} onSaved={onProfile} />
    </section>
  )
}

// One match's two teams as pick buttons. Tapping your current pick again removes it.
function PickButtons({ match, onPick, busy, size = 'sm' }) {
  return (
    <div className={`flex gap-2 ${size === 'lg' ? 'flex-col sm:flex-row' : ''}`} role="group" aria-label={`Who wins ${getTeam(match.team1).short} v ${getTeam(match.team2).short}`}>
      {[match.team1, match.team2].map(teamId => {
        const chosen = match.pick === teamId
        return (
          <button
            key={teamId}
            type="button"
            aria-pressed={chosen}
            disabled={!match.open || busy}
            onClick={() => onPick(match, chosen ? null : teamId)}
            aria-label={`${getTeam(teamId).name} to win`}
            className={`${size === 'lg' ? 'btn flex-1 min-w-0 justify-start py-3' : 'btn-sm'} ${chosen ? 'btn-primary' : 'btn-ghost border border-line'}`}
          >
            <TeamChip teamId={teamId} size={size === 'lg' ? 'md' : 'sm'} />
            {/* The chip already shows the short code, so only the big buttons spell the name out. */}
            {size === 'lg' && <span className="truncate">{getTeam(teamId).name}</span>}
            {chosen && <Check size={14} aria-hidden="true" className="flex-shrink-0" />}
          </button>
        )
      })}
    </div>
  )
}

function predictionText(m) {
  const pick = m.pick ? getTeam(m.pick).short : null
  if (m.status === 'correct') return `You picked ${pick}: right${m.points > 1 ? `, and ${m.points - 1} more for the streak` : ''}`
  if (m.status === 'wrong') return `You picked ${pick}: ${getTeam(m.result.winner).short} won`
  if (m.status === 'no-result') return `You picked ${pick}: no result`
  if (pick) return `You picked ${pick}: waiting for the result`
  return 'No pick'
}

const SHOW_FIRST = 8

function Predictions({ preds, setPreds, user }) {
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState('')
  const [allOpen, setAllOpen] = useState(false)
  const [allPlayed, setAllPlayed] = useState(false)
  const { season, rules, points } = preds
  const featured = preds.matches.find(m => m.id === preds.featuredId) || null
  const upcoming = preds.matches.filter(m => m.open && m.id !== featured?.id)
  const played = preds.matches.filter(m => !m.open && m.pick && m.id !== featured?.id).reverse()

  const onPick = async (match, teamId) => {
    setBusyId(match.id)
    setError('')
    try {
      const res = await api.post('/season/predictions', { matchId: match.id, teamId })
      setPreds(res.data)
    } catch (err) {
      setError(errorText(err, 'Could not save your prediction. Try again.'))
    } finally {
      setBusyId(null)
    }
  }

  const summary = `${plural(points.total, 'point')}, ${points.correct} right, ${points.wrong} wrong. Streak ${points.streak}, best ${points.best}.`

  return (
    <div>
      {featured ? (
        <section className="card p-4 sm:p-6 mb-8" aria-labelledby="featured-heading">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
            <h2 id="featured-heading" className="display text-2xl">{featured.date === season.today ? "Today's match" : 'Next match'}</h2>
            <span className="text-sm text-ink-2">
              {formatDate(featured.date)}
              {stageLabel(featured) && <span className="text-accent">, {stageLabel(featured)}</span>}
            </span>
          </div>
          {featured.venue && <p className="text-sm text-muted mb-4">{featured.venue}</p>}
          <PickButtons match={featured} onPick={onPick} busy={busyId === featured.id} size="lg" />
          <p className="text-sm text-ink-2 mt-4">
            {featured.open
              ? `${featured.pick ? `You picked ${getTeam(featured.pick).short}.` : 'Who wins?'} You can change your pick until 00:00 UTC on ${formatDate(featured.date)}.`
              : featured.pick
                ? `You picked ${getTeam(featured.pick).short}. Picks closed at the start of the day; your points arrive with the result.`
                : 'Picks for this match closed at the start of the day.'}
          </p>
        </section>
      ) : (
        <div className="card mb-8">
          <EmptyState icon={CalendarDays} title={season.phase === 'over' ? `The ${season.year} season is over` : 'Nothing to predict right now'}>
            {season.phase === 'over' || season.phase === 'off'
              ? `Predictions open when the ${season.year ? Number(season.year) + 1 : 'next'} fixtures are out.`
              : 'New matches show up here as soon as they are in the schedule.'}
          </EmptyState>
        </div>
      )}
      {error && <Alert type="danger" className="mb-6">{error}</Alert>}

      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-10">
        <section aria-labelledby="upcoming-heading">
          <SectionHeading id="upcoming-heading" aside={upcoming.length ? plural(upcoming.length, 'match') : null}>Coming up</SectionHeading>
          {upcoming.length ? (
            <>
              <ul className="rows">
                {(allOpen ? upcoming : upcoming.slice(0, SHOW_FIRST)).map(m => (
                  <li key={m.id} className="flex items-center gap-3 py-2.5">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium">{getTeam(m.team1).short} v {getTeam(m.team2).short}</div>
                      <div className="text-xs text-muted">
                        {formatDate(m.date)}{stageLabel(m) && <span className="text-accent">, {stageLabel(m)}</span>}
                      </div>
                    </div>
                    <PickButtons match={m} onPick={onPick} busy={busyId === m.id} />
                  </li>
                ))}
              </ul>
              {!allOpen && upcoming.length > SHOW_FIRST && (
                <button className="btn-ghost btn-sm mt-3" onClick={() => setAllOpen(true)}>Show all {upcoming.length}</button>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">No more matches to predict.</p>
          )}
        </section>

        <section aria-labelledby="played-heading">
          <SectionHeading id="played-heading">Your predictions</SectionHeading>
          <p className="text-sm text-ink-2 mb-3">{summary}</p>
          {played.length ? (
            <>
              <ul className="rows">
                {(allPlayed ? played : played.slice(0, SHOW_FIRST)).map(m => (
                  <li key={m.id} className="flex items-center gap-3 py-2.5">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium">
                        {getTeam(m.team1).short} v {getTeam(m.team2).short}
                        {stageLabel(m) && <span className="text-accent font-normal">, {stageLabel(m)}</span>}
                      </div>
                      <div className="text-xs text-muted">{formatDate(m.date)}: {predictionText(m)}</div>
                    </div>
                    <span className={`score text-lg ${m.points ? 'text-ink' : 'text-muted'}`}>
                      {m.status === 'correct' || m.status === 'wrong' || m.status === 'no-result' ? `+${m.points}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
              {!allPlayed && played.length > SHOW_FIRST && (
                <button className="btn-ghost btn-sm mt-3" onClick={() => setAllPlayed(true)}>Show all {played.length}</button>
              )}
            </>
          ) : (
            <p className="text-sm text-muted">Your picks show up here once their match day starts.</p>
          )}
        </section>
      </div>

      <section aria-labelledby="prediction-rules-heading" className="mt-10 max-w-2xl">
        <SectionHeading id="prediction-rules-heading">How predictions work</SectionHeading>
        <ul className="rows text-sm text-ink-2">
          <li className="py-2.5">Pick the winner of each match. A right pick is +{rules.correct}.</li>
          <li className="py-2.5">Every {rules.streakLength} right in a row adds +{rules.streakBonus} more. A wrong pick ends the streak; a match with no result doesn't.</li>
          <li className="py-2.5">You can change a pick until 00:00 UTC on match day. Tap your pick again to remove it.</li>
          <li className="py-2.5">Your prediction points are added to your squad points on the leaderboard.</li>
        </ul>
        {user?.role === 'guest' && (
          <p className="text-sm text-ink-2 mt-4">
            Guests can try predictions, but they go when the guest account ends. <Link to="/register" className="text-accent underline">Create an account</Link> to keep them.
          </p>
        )}
      </section>
    </div>
  )
}

function ProfileForm({ data, user, onSaved }) {
  const profile = data.profile
  const [name, setName] = useState(profile.displayName || '')
  const [show, setShow] = useState(profile.showOnLeaderboard)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const changed = useMemo(() => name.trim() !== (profile.displayName || '') || show !== profile.showOnLeaderboard, [name, show, profile])

  if (user?.role === 'guest') {
    return <p className="text-sm text-ink-2">Guests aren't ranked. <Link to="/register" className="text-accent underline">Create an account</Link> to join the leaderboard.</p>
  }
  if (!profile.canBeListed) {
    return <p className="text-sm text-ink-2">Admin accounts aren't listed on the leaderboard.</p>
  }

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const body = { displayName: name.trim() || null, showOnLeaderboard: show && !!name.trim() }
      await api.post('/season/profile', body)
      setMsg({ type: 'success', text: body.showOnLeaderboard ? 'Saved. You appear on the leaderboard by this name.' : 'Saved. You are not listed on the leaderboard.' })
      onSaved()
    } catch (err) {
      setMsg({ type: 'danger', text: errorText(err, 'Could not save. Try again.') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="border-t border-line pt-4">
      <label htmlFor="display-name" className="label">Leaderboard name</label>
      <p className="text-xs text-muted mb-2">Shown instead of your login name, which stays private. 3 to 20 characters.</p>
      <div className="flex flex-wrap gap-2">
        <input
          id="display-name"
          className="input flex-1 min-w-[10rem]"
          value={name}
          maxLength={20}
          onChange={(e) => { setName(e.target.value); setMsg(null) }}
          autoComplete="off"
        />
        <button className="btn-secondary" disabled={busy || !changed}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <label className="flex items-center gap-2 mt-3 text-sm">
        <input type="checkbox" checked={show} onChange={(e) => { setShow(e.target.checked); setMsg(null) }} disabled={!name.trim()} />
        Show me on the leaderboard
      </label>
      {msg && <Alert type={msg.type} className="mt-3">{msg.text}</Alert>}
    </form>
  )
}
