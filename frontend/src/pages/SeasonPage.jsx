import React, { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Crown, Trophy } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { api } from '../utils/api'
import { IPL_TEAMS, getTeam } from '../utils/iplData'
import { formatDate, stageLabel } from '../utils/matches'
import { Alert, EmptyState, PageHeader, Plates, SectionHeading, Spinner, TeamChip } from '../components/UI'

// Season picks: one squad of 4 teams for the whole IPL season, scored from every real match,
// plus a leaderboard of everyone who opts in. The server checks every rule; this page only
// helps you build a squad that will pass.

const errorText = (err, fallback) => err.response?.data?.error || fallback
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const PART_TEXT = { win: 'won', 'no-result': 'no result', underdog: 'underdog win', toss: 'won the toss' }

function sameSquad(a, b) {
  if (!a || !b) return false
  return a.captain === b.captain && a.teams.length === b.teams.length && a.teams.every(t => b.teams.includes(t))
}

export default function SeasonPage() {
  const { user } = useAuth()
  const [data, setData] = useState(null)
  const [board, setBoard] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [picked, setPicked] = useState([])
  const [captain, setCaptain] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState(null)

  const load = async () => {
    try {
      const [me, lb] = await Promise.all([api.get('/season/me'), api.get('/season/leaderboard')])
      setData(me.data)
      setBoard(lb.data)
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
        <PageHeader title="Season picks" />
        <Alert type="danger">{loadError}</Alert>
        <button className="btn-secondary mt-4" onClick={load}>Try again</button>
      </div>
    )
  }
  if (!data) {
    return <div className="flex justify-center py-24"><Spinner size="lg" label="Loading season picks" /></div>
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
      <PageHeader title="Season picks">
        Pick {rules.squadSize} teams for the whole IPL season. They score from every real match, with no opponent to wait for.
      </PageHeader>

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
        <Leaderboard board={board} data={data} user={user} onProfile={load} />
      </div>

      <section aria-labelledby="season-rules-heading" className="mt-10 max-w-2xl">
        <SectionHeading id="season-rules-heading">How season points work</SectionHeading>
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
  )
}

function Points({ data }) {
  const { points, season } = data
  return (
    <section aria-labelledby="points-heading">
      <SectionHeading id="points-heading" aside={season.year ? `${season.year} season` : null}>Your points</SectionHeading>
      <div className="flex items-center gap-3 mb-4">
        <span className="text-4xl"><Plates value={points.total} label={`${points.total} points`} flip={false} /></span>
        <span className="text-sm text-ink-2">{points.matches.length} match{points.matches.length === 1 ? '' : 'es'} with your teams scored</span>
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

function Leaderboard({ board, data, user, onProfile }) {
  const entries = board?.entries || []
  const me = board?.me
  return (
    <section aria-labelledby="board-heading">
      <SectionHeading id="board-heading" aside={board?.listed ? plural(board.listed, 'player') : null}>Leaderboard</SectionHeading>
      {entries.length ? (
        <ol className="rows mb-4">
          {entries.map(e => (
            <li key={`${e.rank}-${e.name}`} className={`flex items-center gap-3 py-2 ${e.isMe ? 'text-accent font-medium' : ''}`}>
              <span className="w-8 text-right text-sm text-muted tabular-nums">{e.rank}</span>
              <span className="flex-1 min-w-0 truncate text-sm">{e.name}{e.isMe ? ' (you)' : ''}</span>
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
      <ProfileForm data={data} user={user} onSaved={onProfile} />
    </section>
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
