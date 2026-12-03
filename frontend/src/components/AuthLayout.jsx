import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { Wordmark, ThemeToggle } from './Header'
import { Alert, Spinner } from './UI'

// The order a game actually goes in, so the numbers mean something.
const RULES = [
  ['Pick a home team', 'You and your opponent each take one IPL team for free. It earns extra points when it wins and if it reaches the playoffs.'],
  ['Bid for the rest', 'Each of you has 100 credits for the other eight teams, five teams each. You both see every bid.'],
  ['Score all season', 'When one of your teams plays one of theirs, the real result decides it: a win is 2 points (4 in the playoffs, 6 in the final), no result half that each.'],
]

// "Try as guest": play straight away with a temporary account, no sign-up.
function GuestStart() {
  const { loginAsGuest } = useAuth()
  const navigate = useNavigate()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const start = async () => {
    setError('')
    setLoading(true)
    try {
      await loginAsGuest()
      if (window.location.hostname.endsWith('github.io')) {
        window.location.replace(`${window.location.origin}/Ipl_game/#/lobby`)
      } else {
        navigate('/lobby')
      }
    } catch (err) {
      setError(err.response?.data?.error || "Couldn't start a guest account. Try again.")
      setLoading(false)
    }
  }

  return (
    <div className="mt-6">
      <div className="flex items-center gap-3 text-xs text-muted mb-4" aria-hidden="true">
        <span className="flex-1 border-t border-line" />or<span className="flex-1 border-t border-line" />
      </div>
      {error && <Alert type="danger" className="mb-3">{error}</Alert>}
      <button type="button" onClick={start} className="btn-secondary w-full py-3" disabled={loading} aria-describedby="guest-note">
        {loading ? <Spinner size="sm" label="Starting a guest account" /> : 'Try as guest'}
      </button>
      <p id="guest-note" className="mt-2 text-xs text-muted text-center">No sign-up. A temporary account that lasts 24 hours.</p>
    </div>
  )
}

// Shared frame for the login and register pages: a short pitch on the left, the form on the right.
export default function AuthLayout({ title, children, footer }) {
  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex justify-between items-center px-4 sm:px-6 h-14">
        <Wordmark />
        <ThemeToggle />
      </div>
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-8 grid md:grid-cols-[1fr_minmax(0,26rem)] gap-10 md:gap-16 items-center">
        <section className="order-2 md:order-1" aria-labelledby="pitch-heading">
          <h2 id="pitch-heading" className="display text-4xl sm:text-5xl max-w-md">Buy IPL teams at auction, then follow them all season.</h2>
          <p className="text-ink-2 mt-3 max-w-md">A two-player game on the IPL 2026 season, with virtual credits only.</p>
          <ol className="mt-8 space-y-4 max-w-md">
            {RULES.map(([name, text], i) => (
              <li key={name} className="flex gap-4">
                <span className="score text-2xl text-accent w-6 flex-shrink-0">{i + 1}</span>
                <div>
                  <div className="font-medium">{name}</div>
                  <p className="text-sm text-ink-2">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <section className="order-1 md:order-2 card p-6 sm:p-8" aria-labelledby="form-heading">
          <h1 id="form-heading" className="display text-3xl mb-6">{title}</h1>
          {children}
          <GuestStart />
          {footer && <div className="mt-6 pt-5 border-t border-line text-sm text-ink-2">{footer}</div>}
        </section>
      </div>
    </div>
  )
}
