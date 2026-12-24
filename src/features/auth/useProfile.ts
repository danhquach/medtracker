import { useCallback, useEffect, useState } from 'react'
import { getProfile } from '../../data/profile'
import { useDataVersion } from '../../data/useDataVersion'
import type { Profile } from '../../lib/types'
import { errorText } from '../../lib/errorText'

export function useProfileState(): { profile: Profile | null; error: string | null; retry: () => void } {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const version = useDataVersion()
  useEffect(() => {
    let alive = true
    getProfile().then(
      (p) => {
        if (!alive) return
        setProfile(p)
        setError(null)
      },
      (e: unknown) => {
        console.error('profile load failed', e)
        if (alive) setError(errorText(e, 'Could not load your profile'))
      },
    )
    return () => {
      alive = false
    }
  }, [attempt, version])
  const retry = useCallback(() => {
    setError(null)
    setAttempt((n) => n + 1)
  }, [])
  return { profile, error, retry }
}

export function useProfile(): Profile | null {
  return useProfileState().profile
}
