import React, { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Cpu, LogIn, Plus, Search, Users, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useGame } from '../context/GameContext'
import { InviteCodeBox, Alert, Spinner, PageHeader, SectionHeading, GuestNotice } from '../components/UI'

const STEPS = [
  ['Start a game', 'Find an opponent online, play the computer, or send an invite code to a friend.'],
  ['Pick a home team', 'Each of you takes one team for free. First come, first served. It earns 1 extra point every time it wins, and 3 if it reaches the playoffs.'],
  ['Auction', 'The other teams come up one at a time and you both see every bid. Beat the highest bid to take the lead; each new bid gives the other side 10 seconds to answer. Pass to drop out. 100 credits, five teams each. Each team has a guide price, a rough value rather than a minimum: bids can go lower or higher. Teams nobody bid on get one more chance at the end, and once one of you has five, the rest go to the other at guide price.'],
  ['Play the season', 'Points come from the real IPL results whenever your teams play theirs.'],
]

const DIFFICULTIES = [
  ['easy', 'Easy', 'Bids low and often lets teams go.'],
  ['normal', 'Normal', 'Bids sensibly, with some surprises.'],
  ['hard', 'Hard', 'Goes after the strong teams and spends everything.'],
]

// After this long without a match, suggest playing the computer instead.
const SUGGEST_COMPUTER_AFTER_SECONDS = 60

const formatWait = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export default function LobbyPage() {
  const { user } = useAuth()
  const { session, createSession, createComputerSession, joinSession, loading, findOpponent, checkSearch, stopSearching } = useGame()
  const navigate = useNavigate()
  const [inviteInput, setInviteInput] = useState('')
  const [joinError, setJoinError] = useState('')
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)
  const [difficulty, setDifficulty] = useState('normal')
  const [startingCpu, setStartingCpu] = useState(false)
  const [cpuError, setCpuError] = useState('')
  const waitingForOpponent = session?.session?.status === 'waiting'

  // --- Find an opponent (matchmaking) ---
  const [searching, setSearching] = useState(false)
  const [startingSearch, setStartingSearch] = useState(false)
  const [searchStartedAt, setSearchStartedAt] = useState(0)
  const [searchError, setSearchError] = useState('')
  const [searchingNow, setSearchingNow] = useState(0)
  const [nowTs, setNowTs] = useState(() => Date.now())
  const searchingRef = useRef(false)
  searchingRef.current = searching
  const waitedSeconds = searching ? Math.max(0, Math.floor((nowTs - searchStartedAt) / 1000)) : 0

  const startSearch = async () => {
    setSearchError('')
    setStartingSearch(true)
    try {
      const r = await findOpponent()
      if (r.status !== 'matched') { // when matched, the "already in a game" effect below navigates
        setSearchStartedAt(Date.now())
        setNowTs(Date.now())
        setSearching(true)
      }
    } catch (err) {
      setSearchError(err.response?.data?.error || "Couldn't start searching. Try again.")
    } finally { setStartingSearch(false) }
  }

  const cancelSearch = () => {
    setSearching(false)
    stopSearching()
  }

  // While searching: check in every 2 s (this is also what keeps you on the waiting list).
  useEffect(() => {
    if (!searching) return
    const tick = setInterval(() => setNowTs(Date.now()), 1000)
    const poll = setInterval(async () => {
      try {
        const r = await checkSearch()
        if (r.status === 'matched') setSearching(false)
        else if (r.status === 'idle') {
          // Dropped from the list (e.g. the server restarted): join again.
          const again = await findOpponent()
          if (again.status === 'matched') setSearching(false)
        }
      } catch { /* keep trying on the next check-in */ }
    }, 2000)
    return () => { clearInterval(tick); clearInterval(poll) }
  }, [searching]) // eslint-disable-line react-hooks/exhaustive-deps

  // While not searching: every 10 s, see how many players are looking for a game right now.
  useEffect(() => {
    if (searching || session) return
    let cancelled = false
    const look = async () => {
      try {
        const r = await checkSearch()
        if (!cancelled && r.status === 'idle') setSearchingNow(r.searchingNow || 0)
      } catch { /* not important */ }
    }
    look()
    const id = setInterval(look, 10000)
    return () => { cancelled = true; clearInterval(id) }
  }, [searching, session]) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the lobby while searching takes you off the waiting list.
  useEffect(() => () => { if (searchingRef.current) stopSearching() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const handleComputer = async () => {
    setCpuError('')
    setSearching(false)
    setStartingCpu(true)
    try {
      const s = await createComputerSession(difficulty)
      if (s?.session?.status === 'active') navigate('/game/dashboard')
      else navigate('/auction')
    } catch (err) {
      setCpuError(err.response?.data?.error || "Couldn't start a game. Try again.")
    } finally { setStartingCpu(false) }
  }

  // Already in a game: go to the right screen.
  React.useEffect(() => {
    if (session) {
      const status = session.session?.status
      if (status === 'active') navigate('/game/dashboard')
      else if (status === 'auction') navigate('/auction')
    }
  }, [session, navigate])

  const handleCreate = async () => {
    setCreateError('')
    setCreating(true)
    try {
      const s = await createSession()
      const status = s?.session?.status
      if (status === 'active') navigate('/game/dashboard')
      else if (status === 'auction') navigate('/auction')
      else if (status !== 'waiting') setCreateError('The game was created but something unexpected happened. Refresh the page.')
    } catch (err) {
      setCreateError(err.response?.data?.error || "Couldn't create a game. Try again.")
    } finally { setCreating(false) }
  }

  const handleJoin = async (e) => {
    e?.preventDefault()
    if (!inviteInput.trim()) { setJoinError('Enter the invite code from your opponent.'); return }
    setJoinError('')
    setJoining(true)
    try {
      const s = await joinSession(inviteInput.trim().toUpperCase())
      if (s?.session?.status === 'auction') navigate('/auction')
    } catch (err) {
      setJoinError(err.response?.data?.error || "Couldn't join that game. Check the code.")
    } finally { setJoining(false) }
  }

  if (loading && !session) return (
    <div className="min-h-[60vh] flex items-center justify-center text-muted"><Spinner size="lg" /></div>
  )

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 sm:py-12">
      <PageHeader title={waitingForOpponent ? 'Waiting for your opponent' : 'Start a game'}>
        {waitingForOpponent
          ? 'Send this code to your opponent. The auction starts as soon as they join.'
          : 'A game is you against one opponent for the whole IPL season: another player, a friend, or the computer.'}
      </PageHeader>

      <GuestNotice user={user} className="mb-6" />

      {waitingForOpponent ? (
        <div className="max-w-md space-y-3">
          <InviteCodeBox code={session?.session?.inviteCode} />
          <p className="flex items-center gap-2 text-sm text-ink-2">
            <span className="live-dot w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
            Waiting for them to join…
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          <section className="card p-6 flex flex-col" aria-labelledby="find-heading">
            <h2 id="find-heading" className="display text-2xl flex items-center gap-2">
              <Users size={22} className="text-accent" aria-hidden="true" />Find an opponent
            </h2>
            {!searching ? (
              <>
                <p className="text-sm text-ink-2 mt-2">Get paired with another player who is looking for a game right now.</p>
                <p className="text-sm mt-3 mb-5 flex-1 flex items-start gap-2" aria-live="polite">
                  {searchingNow > 0 ? (
                    <><span className="live-dot w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
                      <span className="font-medium">{searchingNow === 1 ? '1 player is' : `${searchingNow} players are`} looking for a game right now</span></>
                  ) : (
                    <span className="text-muted">Nobody is searching right now. Start a search and the next player is yours.</span>
                  )}
                </p>
                {searchError && <Alert type="danger" className="mb-4">{searchError}</Alert>}
                <button className="btn-primary w-full py-3" onClick={startSearch} disabled={startingSearch}>
                  {startingSearch ? <Spinner size="sm" label="Starting search" /> : <><Search size={18} aria-hidden="true" />Find an opponent</>}
                </button>
              </>
            ) : (
              <div className="flex-1 flex flex-col" role="status" aria-live="polite">
                <div className="flex items-center gap-3 mt-4">
                  <span className="live-dot w-2.5 h-2.5 rounded-full bg-accent" aria-hidden="true" />
                  <span className="font-medium">Searching for an opponent…</span>
                  <span className="score text-2xl ml-auto" aria-label={`Waiting ${waitedSeconds} seconds`}>{formatWait(waitedSeconds)}</span>
                </div>
                <p className="text-sm text-ink-2 mt-2 flex-1">You're first in line. The next player who searches is matched with you straight away. Keep this page open.</p>
                {waitedSeconds >= SUGGEST_COMPUTER_AFTER_SECONDS && (
                  <Alert type="info" className="mt-4">
                    <div className="font-medium">Nobody has turned up yet</div>
                    <p className="text-ink-2 mt-1">Play the computer instead, or keep waiting.</p>
                    <button className="btn-secondary btn-sm mt-3" onClick={handleComputer} disabled={startingCpu}>
                      <Cpu size={16} aria-hidden="true" />Play the computer ({DIFFICULTIES.find(([v]) => v === difficulty)[1]})
                    </button>
                  </Alert>
                )}
                <button className="btn-secondary w-full py-3 mt-4" onClick={cancelSearch}>
                  <X size={18} aria-hidden="true" />Stop searching
                </button>
              </div>
            )}
          </section>

          <section className="card p-6 flex flex-col" aria-labelledby="cpu-heading">
            <div className="flex-1">
              <div>
                <h2 id="cpu-heading" className="display text-2xl flex items-center gap-2">
                  <Cpu size={22} className="text-accent" aria-hidden="true" />Play the computer
                </h2>
                <p className="text-sm text-ink-2 mt-2">No opponent needed. The computer bids against you live, with a limit you can't see, and its teams score from the same real results.</p>
              </div>
              <div className="mt-4">
                <div role="radiogroup" aria-label="Difficulty" className="grid grid-cols-3 gap-1 p-1 bg-inset rounded-card">
                  {DIFFICULTIES.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={difficulty === value}
                      onClick={() => setDifficulty(value)}
                      className={`px-4 py-2 text-sm rounded border transition-colors ${difficulty === value ? 'bg-[var(--glass-strong)] border-[color:var(--glass-edge)] shadow-[inset_0_1px_0_var(--glass-hi)] text-ink font-medium' : 'border-transparent text-muted hover:text-ink'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted mt-2" aria-live="polite">{DIFFICULTIES.find(([v]) => v === difficulty)[2]}</p>
              </div>
            </div>
            {cpuError && <Alert type="danger" className="mt-4">{cpuError}</Alert>}
            <button className="btn-secondary w-full py-3 mt-5" onClick={handleComputer} disabled={startingCpu}>
              {startingCpu ? <Spinner size="sm" label="Starting game" /> : <><Cpu size={18} aria-hidden="true" />Start against the computer</>}
            </button>
          </section>

          {/* Playing a friend is one flow (create, or join with their code), so it's one section, not two cards. */}
          <section className="md:col-span-2 mt-4 pt-6 border-t border-line grid md:grid-cols-2 gap-x-4 gap-y-4" aria-labelledby="friend-heading">
            <div>
              <h2 id="friend-heading" className="display text-2xl">Play a friend</h2>
              <p className="text-sm text-ink-2 mt-2 max-w-sm">Create a game and send your friend the invite code, or enter the code they sent you.</p>
            </div>
            <div className="space-y-3">
              {createError && <Alert type="danger">{createError}</Alert>}
              <button className="btn-secondary w-full py-3" onClick={handleCreate} disabled={creating}>
                {creating ? <Spinner size="sm" label="Creating game" /> : <><Plus size={18} aria-hidden="true" />Create a game</>}
              </button>
              {joinError && <Alert type="danger">{joinError}</Alert>}
              <form onSubmit={handleJoin} className="flex gap-2">
                <label htmlFor="invite" className="sr-only">Invite code from your friend</label>
                <input
                  id="invite"
                  className="input score text-xl tracking-[0.25em] uppercase placeholder:normal-case placeholder:tracking-normal placeholder:text-base placeholder:font-body flex-1 min-w-0"
                  placeholder="Friend's code"
                  value={inviteInput}
                  onChange={e => setInviteInput(e.target.value.toUpperCase())}
                  maxLength={6}
                  autoComplete="off"
                />
                <button type="submit" className="btn-secondary px-5" disabled={joining}>
                  {joining ? <Spinner size="sm" label="Joining" /> : <><LogIn size={18} aria-hidden="true" />Join</>}
                </button>
              </form>
            </div>
          </section>
        </div>
      )}

      <div className="grid md:grid-cols-[3fr_2fr] gap-8 mt-12">
        <section aria-labelledby="how-heading">
          <SectionHeading id="how-heading">How to play</SectionHeading>
          <ol className="divide-rows border-y border-line">
            {STEPS.map(([name, text], i) => (
              <li key={name} className="flex gap-4 py-3.5">
                <span className="score text-xl text-accent w-5 flex-shrink-0">{i + 1}</span>
                <div>
                  <div className="font-medium">{name}</div>
                  <p className="text-sm text-ink-2">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="points-heading">
          <SectionHeading id="points-heading">Points</SectionHeading>
          <table className="w-full text-sm">
            <tbody className="divide-rows border-y border-line">
              <tr><td className="py-2.5">Your team beats theirs</td><td className="py-2.5 text-right"><span className="tag-win score text-sm">+2</span></td></tr>
              <tr><td className="py-2.5">…in a playoff, or in the final</td><td className="py-2.5 text-right whitespace-nowrap"><span className="tag-win score text-sm">+4</span> <span className="tag-win score text-sm">+6</span></td></tr>
              <tr><td className="py-2.5">Tie or no result</td><td className="py-2.5 text-right"><span className="tag-draw score text-sm">half each</span></td></tr>
              <tr><td className="py-2.5">Your team loses</td><td className="py-2.5 text-right"><span className="tag-neutral score text-sm">0</span></td></tr>
              <tr><td className="py-2.5">Your home team wins</td><td className="py-2.5 text-right"><span className="tag-accent score text-sm">+1 more</span></td></tr>
              <tr><td className="py-2.5">Your home team reaches the playoffs</td><td className="py-2.5 text-right"><span className="tag-accent score text-sm">+3</span></td></tr>
            </tbody>
          </table>
          <p className="text-sm text-ink-2 mt-4">
            Pick your home team with care: it's free, and it earns extra points when it wins and if it reaches the playoffs.
          </p>
          <p className="text-sm text-ink-2 mt-2">
            If you own both teams in a match, you pick which side you play before match day and your opponent gets the other.
            No free points.
          </p>
        </section>
      </div>
    </div>
  )
}
