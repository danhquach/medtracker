import { useCallback, useEffect, useState } from 'react'
import { bootSession } from './boot'
import { dataChanged, hasSavedData, markSlow, serverChanged } from './offline/sync'

const SAVED_DATA_AFTER_MS = 1000
const STALLED_AFTER_MS = 10_000

type Phase = 'loading' | 'ready' | 'stalled'

/**
 * Startup work for a signed-in user. Screens wait for it (it creates today's doses), but only for a
 * second when there is saved data to show: it then finishes behind them and they load again.
 * 'stalled': no answer and nothing saved, so offer a retry.
 */
export function useBoot(userId: string | undefined): { phase: Phase; retry: () => void } {
  const [state, setState] = useState<{ userId: string; phase: Phase } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!userId) return
    let alive = true
    let shown = false // screens are up already, on saved data
    let stalled = false
    const set = (phase: Phase) => alive && setState({ userId, phase })
    const early = setTimeout(async () => {
      if (!(await hasSavedData()) || !alive || shown) return
      shown = true
      markSlow()
      set('ready')
    }, SAVED_DATA_AFTER_MS)
    const giveUp = setTimeout(() => {
      if (shown) return
      stalled = true
      set('stalled')
    }, STALLED_AFTER_MS)
    void bootSession().finally(async () => {
      clearTimeout(early)
      clearTimeout(giveUp)
      if (!alive) return
      if (shown) {
        await serverChanged() // a load from before today's doses were created is read again
        await dataChanged()
      } else if (!stalled || (await hasSavedData())) {
        shown = true
        set('ready')
      }
    })
    return () => {
      alive = false
      clearTimeout(early)
      clearTimeout(giveUp)
    }
  }, [userId, attempt])
  const retry = useCallback(() => {
    setState(null)
    setAttempt((n) => n + 1)
  }, [])
  return { phase: state && state.userId === userId ? state.phase : 'loading', retry }
}
