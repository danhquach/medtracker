import { useCallback, useEffect, useRef, useState } from 'react'
import { getProfile, updateProfile, type ProfilePatch } from '../../data/profile'
import type { Profile } from '../../lib/types'
import { needsPasswordFinish } from '../auth/auth'
import LoadError from '../auth/LoadError'
import SetPasswordForm from '../auth/SetPasswordForm'
import { useSession } from '../auth/useSession'
import { useDeviceNotificationState } from '../notifications/useDeviceNotificationState'
import { Notice } from '../../components/layout'
import AboutSection from './AboutSection'
import AccountSection from './AccountSection'
import DangerZone from './DangerZone'
import MedicationsSection from './MedicationsSection'
import ReminderStatus from './ReminderStatus'
import RemindersSection from './RemindersSection'
import { errorText } from '../../lib/errorText'
import { useDataVersion } from '../../data/useDataVersion'
import type { SettingKey } from './Saved'

export default function Settings() {
  const { user } = useSession()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [nickname, setNickname] = useState('')
  const [saved, setSaved] = useState<SettingKey | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const device = useDeviceNotificationState()

  const [profileError, setProfileError] = useState<string | null>(null)
  const alive = useRef(true)
  const saveSeq = useRef(0)
  const loadedNickname = useRef('')
  const version = useDataVersion()

  const loadProfile = useCallback(async (keepTyped = false) => {
    const seq = saveSeq.current
    try {
      const p = await getProfile()
      if (!alive.current || seq !== saveSeq.current) return // a setting saved meanwhile wins
      setProfile(p)
      const before = loadedNickname.current
      loadedNickname.current = p.nickname ?? ''
      setNickname((typed) => (keepTyped && typed !== before ? typed : (p.nickname ?? '')))
      setProfileError(null)
    } catch (e) {
      console.error('profile load failed', e)
      if (alive.current) setProfileError(errorText(e, 'Could not load your profile'))
    }
  }, [])

  useEffect(() => {
    alive.current = true
    queueMicrotask(() => void loadProfile(true)) // a background reload keeps what is being typed
    return () => {
      alive.current = false
    }
  }, [loadProfile, version])

  // Every setting saves on change. Only the most recent save may write state; on failure, show what the server actually holds.
  async function save(patch: ProfilePatch) {
    setError(null)
    setSaved(null)
    const seq = ++saveSeq.current
    try {
      const row = await updateProfile(patch)
      if (seq === saveSeq.current) {
        setProfile(row)
        loadedNickname.current = row.nickname ?? ''
        setSaved(Object.keys(patch)[0] as SettingKey)
      }
    } catch (e) {
      setError(errorText(e, 'Could not save'))
      if (seq === saveSeq.current) await loadProfile()
    }
  }

  const section = { profile, saved, save, onError: setError }

  return (
    <main className="stack settings">
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      {profileError && !profile && <LoadError message={profileError} onRetry={() => void loadProfile()} />}
      {needsPasswordFinish(user, profile) && <SetPasswordForm />}

      <ReminderStatus state={device.state} zone={profile?.time_zone ?? null} />
      <RemindersSection {...section} device={device} onNotice={setNotice} />
      <MedicationsSection {...section} />
      <AboutSection />
      <AccountSection {...section} user={user} nickname={nickname} onNicknameChange={setNickname} />
      <DangerZone onError={setError} />
    </main>
  )
}
