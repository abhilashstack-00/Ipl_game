import React, { useEffect, useState } from 'react'
import { api } from '../utils/api'
import { Spinner } from './UI'
import { Wordmark, ThemeToggle } from './Header'

// Render's free tier puts the backend to sleep when nobody is playing; the first request then
// takes 30-60 s. Wait for /api/health before loading the app, and explain the wait if it's slow.
// This also stops a slow cold start from looking like an expired login.
// Logged-out visitors (and search engines) get the login page straight away instead, with a small
// note while the server wakes: that page needs no server to show, and Google indexes what it renders.
const SHOW_AFTER_MS = 1500
const GIVE_UP_HINT_S = 90

function hasSavedLogin() {
  try { return Boolean(localStorage.getItem('ipl_token')) } catch { return false }
}

export default function ServerGate({ children }) {
  const [state, setState] = useState('checking') // checking | waking | ready
  const [elapsed, setElapsed] = useState(0)
  const [showAppNow] = useState(() => !hasSavedLogin())

  useEffect(() => {
    let cancelled = false
    const start = Date.now()
    const slow = setTimeout(() => { if (!cancelled) setState(s => (s === 'checking' ? 'waking' : s)) }, SHOW_AFTER_MS)
    const tick = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000)

    const ping = async () => {
      while (!cancelled) {
        try {
          await api.get('/health', { timeout: 20000 })
          if (!cancelled) setState('ready')
          return
        } catch {
          await new Promise(r => setTimeout(r, 3000))
        }
      }
    }
    ping().finally(() => clearInterval(tick))

    return () => { cancelled = true; clearTimeout(slow); clearInterval(tick) }
  }, [])

  // Always the same fragment around children, so the app isn't remounted when the server answers.
  if (state === 'ready' || showAppNow) {
    return (
      <>
        {children}
        {state === 'waking' && <div aria-hidden="true" className="h-24" />}
        {state === 'waking' && (
          // Bottom left: clear of the login form on desktop, and of toasts (bottom right on desktop, top on phones).
          <div className="card card-solid fixed z-50 bottom-4 inset-x-4 sm:inset-x-auto sm:left-4 sm:max-w-sm px-4 py-3 flex items-center gap-3 text-sm text-ink-2">
            <span className="text-accent"><Spinner size="sm" label="Starting the server" /></span>
            <span>Waking up the game server ({elapsed}s). Logging in can take up to a minute the first time.</span>
          </div>
        )}
      </>
    )
  }
  if (state === 'checking') return null

  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex justify-end p-3"><ThemeToggle /></div>
      <main className="flex-1 flex items-center justify-center px-4 pb-16">
        <div className="card max-w-sm w-full text-center fade-in px-6 py-10">
          <Wordmark className="text-3xl" />
          <div className="flex justify-center my-8 text-accent"><Spinner size="lg" label="Starting the server" /></div>
          <h1 className="font-medium text-lg">Waking up the game server</h1>
          <p className="text-ink-2 text-sm mt-2">
            The free server sleeps when nobody is playing. It usually takes 30 to 60 seconds to start,
            and this page continues on its own.
          </p>
          <div className="score text-2xl mt-6 text-muted" aria-live="off">{elapsed}s</div>
          {elapsed >= GIVE_UP_HINT_S && (
            <div className="mt-6 text-sm">
              <p className="text-ink-2">This is taking longer than usual. Check your connection, or try again.</p>
              <button className="btn-secondary mt-3" onClick={() => window.location.reload()}>Try again</button>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
