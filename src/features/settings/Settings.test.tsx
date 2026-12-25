import type { User } from '@supabase/supabase-js'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT_DATA } from '../dinLookup/dataVersion'
import Settings from './Settings'

const renderSettings = (at = '/settings') =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <Settings />
    </MemoryRouter>,
  )

const m = vi.hoisted(() => ({
  session: { user: null as unknown },
  getProfile: vi.fn(),
  updateProfile: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
  unsynced: vi.fn(() => Promise.resolve(0)),
  invoke: vi.fn(),
  localSignOut: vi.fn(() => Promise.resolve({ error: null })),
  deviceState: { state: 'off' as string | null },
  refresh: vi.fn(),
  enablePush: vi.fn(),
  setDeviceEnabled: vi.fn(() => Promise.resolve()),
  showNotification: vi.fn(() => Promise.resolve()),
  canShare: false,
  shareFile: vi.fn(() => Promise.resolve()),
  restricted: false,
  allowBackgroundUse: vi.fn(() => Promise.resolve()),
  android: false,
  canOpenObtainium: true,
  checkInObtainium: vi.fn(() => Promise.resolve()),
  installed: null as { name: string; code: number } | null,
}))

vi.mock('../auth/useSession', () => ({ useSession: () => ({ loading: false, user: m.session.user }) }))
vi.mock('../../data/profile', () => ({
  getProfile: m.getProfile,
  updateProfile: m.updateProfile,
}))
vi.mock('../../data/meds', () => ({ listMeds: () => Promise.resolve([]), listSchedules: () => Promise.resolve([]) }))
vi.mock('../auth/auth', async (orig) => ({
  ...(await orig<typeof import('../auth/auth')>()),
  signOut: m.signOut,
  unsyncedBeforeSignOut: m.unsynced,
}))
vi.mock('../../lib/supabase', () => ({
  supabase: { functions: { invoke: m.invoke }, auth: { signOut: m.localSignOut } },
}))
vi.mock('../notifications/useDeviceNotificationState', () => ({
  useDeviceNotificationState: () => ({ state: m.deviceState.state, refresh: m.refresh }),
}))
vi.mock('../../native/backgroundUse', () => ({
  backgroundRestricted: () => Promise.resolve(m.restricted),
  allowBackgroundUse: m.allowBackgroundUse,
}))
vi.mock('../../native/appVersion', () => ({
  isAndroidApp: () => m.android,
  installedAndroidVersion: () => Promise.resolve(m.installed),
}))
vi.mock('../../native/obtainium', () => ({
  canOpenObtainium: () => m.canOpenObtainium,
  checkInObtainium: m.checkInObtainium,
}))
vi.mock('../../native/shareFile', () => ({ canShareFile: () => m.canShare, shareFile: m.shareFile }))
vi.mock('../../push/subscribe', () => ({
  enablePushOnThisDevice: m.enablePush,
  setDeviceEnabled: m.setDeviceEnabled,
  deviceLabel: () => 'Chrome on macOS',
}))

const profile = {
  user_id: 'u1', nickname: 'Sam', time_zone: 'America/Toronto', snooze_minutes: 10,
  suggestions_enabled: true, password_set: true,
}
const asUser = (extra: Partial<User> = {}) => {
  m.session.user = { id: 'u1', email: 'a@b.c', is_anonymous: false, ...extra }
}

beforeEach(() => {
  vi.clearAllMocks()
  asUser()
  m.deviceState.state = 'off'
  m.canShare = false
  m.restricted = false
  m.android = false
  m.canOpenObtainium = true
  m.getProfile.mockResolvedValue(profile)
  m.updateProfile.mockImplementation((patch) => Promise.resolve({ ...profile, ...patch }))
  m.invoke.mockResolvedValue({ data: {}, error: null })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve({ showNotification: m.showNotification }) },
  })
})

const loaded = async () => {
  renderSettings()
  await screen.findByLabelText(/Snooze length/)
}

describe('Settings', () => {
  it('saves the time zone', async () => {
    await loaded()
    fireEvent.change(screen.getByLabelText(/Time zone/), { target: { value: 'America/Vancouver' } })
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledWith({ time_zone: 'America/Vancouver' }))
  })

  it('shows why a time zone save failed', async () => {
    m.updateProfile.mockRejectedValueOnce(new Error('bad zone'))
    await loaded()
    fireEvent.change(screen.getByLabelText(/Time zone/), { target: { value: 'America/Vancouver' } })
    expect((await screen.findByRole('alert')).textContent).toContain('bad zone')
  })

  it('saves snooze length, suggestions toggle and nickname', async () => {
    await loaded()
    fireEvent.change(screen.getByLabelText(/Snooze length/), { target: { value: '30' } })
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledWith({ snooze_minutes: 30 }))
    fireEvent.click(screen.getByRole('switch', { name: /suggestions/i }))
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledWith({ suggestions_enabled: false }))
  })

  it('saves the nickname on leaving the field, with no Save button, and confirms it', async () => {
    await loaded()
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
    const input = screen.getByLabelText(/Nickname/)
    fireEvent.change(input, { target: { value: ' Alex ' } })
    fireEvent.blur(input)
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledWith({ nickname: 'Alex' }))
    expect((await screen.findByText('Saved')).closest('label')?.textContent).toContain('Nickname')
  })

  it('a nickname the server refuses goes back to the saved one', async () => {
    m.updateProfile.mockRejectedValue(new Error('refused'))
    renderSettings()
    await waitFor(() => expect((screen.getByLabelText(/Nickname/) as HTMLInputElement).value).toBe('Sam'))
    fireEvent.change(screen.getByLabelText(/Nickname/), { target: { value: 'Bob' } })
    fireEvent.blur(screen.getByLabelText(/Nickname/))
    await screen.findByText('refused')
    await waitFor(() => expect((screen.getByLabelText(/Nickname/) as HTMLInputElement).value).toBe('Sam'))
  })

  it('does not save an unchanged nickname', async () => {
    await loaded()
    fireEvent.blur(screen.getByLabelText(/Nickname/))
    expect(m.updateProfile).not.toHaveBeenCalled()
  })

  it('confirms every setting with Saved next to it', async () => {
    await loaded()
    fireEvent.change(screen.getByLabelText(/Snooze length/), { target: { value: '30' } })
    expect((await screen.findByText('Saved')).closest('label')?.textContent).toContain('Snooze length')
    fireEvent.click(screen.getByRole('switch', { name: /suggestions/i }))
    await waitFor(() => expect(screen.getByText('Saved').closest('label')?.textContent).toContain('suggestions'))
  })

  it('offers a short list of Canada and US zones, with the saved one selected', async () => {
    await loaded()
    const select = screen.getByLabelText(/Time zone/) as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect(select.value).toBe('America/Toronto')
    const values = [...select.options].map((o) => o.value)
    expect(values).toEqual(expect.arrayContaining(['America/St_Johns', 'America/Halifax', 'America/Vancouver', 'Pacific/Honolulu']))
    expect(screen.getByRole('option', { name: /Eastern \(ET\)/ })).toBeTruthy()
  })

  it('keeps a saved zone that is not in the short list as a choice', async () => {
    m.getProfile.mockResolvedValue({ ...profile, time_zone: 'Europe/London' })
    await loaded()
    const select = screen.getByLabelText(/Time zone/) as HTMLSelectElement
    expect(select.value).toBe('Europe/London')
    expect(select.options[0].textContent).toBe('Europe/London')
  })

  it("offers the device's detected time zone when it differs", async () => {
    m.getProfile.mockResolvedValue({ ...profile, time_zone: 'Pacific/Auckland' })
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: `Use this device's time zone (${detected})` }))
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledWith({ time_zone: detected }))
  })

  it('turns notifications on for this device', async () => {
    m.enablePush.mockResolvedValue('ok')
    await loaded()
    fireEvent.click(screen.getByRole('switch', { name: /on this device/i }))
    await waitFor(() => expect(m.setDeviceEnabled).toHaveBeenCalledWith(true))
    expect(m.enablePush).toHaveBeenCalledWith('Chrome on macOS')
    expect(m.refresh).toHaveBeenCalled()
  })

  it('turns notifications off for this device', async () => {
    m.deviceState.state = 'on'
    await loaded()
    fireEvent.click(screen.getByRole('switch', { name: /on this device/i }))
    await waitFor(() => expect(m.setDeviceEnabled).toHaveBeenCalledWith(false))
    expect(m.enablePush).not.toHaveBeenCalled()
  })

  it('shows guidance instead of a toggle when permission is denied', async () => {
    m.deviceState.state = 'denied'
    await loaded()
    expect(screen.queryByRole('switch', { name: /on this device/i })).toBeNull()
    expect(screen.getByText(/blocked/i)).toBeTruthy()
  })

  it('marks the device switch busy while it changes', async () => {
    m.enablePush.mockImplementation(() => new Promise(() => {}))
    await loaded()
    const sw = screen.getByRole('switch', { name: /on this device/i })
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'))
  })

  it.each(['off', 'denied', 'unsupported'])('hides Send test notification when notifications are %s', async (state) => {
    m.deviceState.state = state
    await loaded()
    expect(screen.queryByRole('button', { name: 'Send test notification' })).toBeNull()
  })

  it('says at the top that reminders are on, with the time zone city', async () => {
    m.deviceState.state = 'on'
    await loaded()
    expect(screen.getByText('Reminders are on')).toBeTruthy()
    expect(screen.getByText('This device · Toronto time')).toBeTruthy()
  })

  it.each([
    ['off', 'Reminders are off on this device'],
    ['denied', "Reminders can't reach this device"],
    ['unsupported', "This browser can't show reminders"],
  ])('says at the top when reminders are %s', async (state, title) => {
    m.deviceState.state = state
    await loaded()
    expect(screen.getByText(title)).toBeTruthy()
    expect(screen.queryByText('Reminders are on')).toBeNull()
  })

  it('describes each setting in plain language', async () => {
    m.deviceState.state = 'on'
    await loaded()
    const desc = (el: HTMLElement) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent
    expect(desc(screen.getByRole('switch', { name: /on this device/i }))).toMatch(/dose is due/)
    expect(desc(screen.getByLabelText(/Snooze length/))).toMatch(/Snooze waits/)
    expect(desc(screen.getByLabelText(/Time zone/))).toMatch(/Dose times follow/)
    expect(desc(screen.getByRole('switch', { name: /suggestions/i }))).toMatch(/as you type/)
  })

  it('About shows the product data date and licence line', async () => {
    await loaded()
    const about = screen.getByRole('region', { name: 'About' })
    expect(about.textContent).toContain(
      `Product data as of ${PRODUCT_DATA.generatedAt}. Contains information licensed under the Open Government Licence – Canada.`,
    )
  })

  it('shows the web version, and no Android version in a browser (MT-205)', async () => {
    await loaded()
    const about = screen.getByRole('region', { name: 'About' })
    expect(about.textContent).toContain('Web app version: 2026-12-24 (abc1234)')
    expect(about.textContent).not.toContain('Android')
    expect(about.textContent).not.toContain('Obtainium')
  })

  it('opens Obtainium to update, or says why it could not (MT-217)', async () => {
    m.android = true
    m.installed = { name: '1.1', code: 2 }
    m.checkInObtainium.mockRejectedValueOnce(new Error("Obtainium isn't installed"))
    await loaded()
    fireEvent.click(await screen.findByRole('button', { name: 'Update in Obtainium' }))
    expect((await screen.findByRole('alert')).textContent).toContain("Obtainium isn't installed")
    fireEvent.click(screen.getByRole('button', { name: 'Update in Obtainium' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(m.checkInObtainium).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('link', { name: 'See the setup steps' }).getAttribute('href')).toBe(
      'https://github.com/danhquach/medtracker#install-for-reminders',
    )
  })

  it('has no button in an Android app that cannot open Obtainium (MT-217)', async () => {
    m.android = true
    m.installed = null
    m.canOpenObtainium = false
    await loaded()
    expect(await screen.findByText('Open Obtainium to update.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'See the setup steps' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Update in Obtainium' })).toBeNull()
  })

  it('does not mention Obtainium when the Android app is up to date (MT-217)', async () => {
    m.android = true
    m.installed = { name: '1.2', code: 3 }
    await loaded()
    expect(await screen.findByText(/Up to date/)).toBeTruthy()
    expect(screen.queryByText(/Obtainium/)).toBeNull()
  })

  it.each([
    ['up to date', { name: '1.2', code: 3 }, '1.2 · Up to date'],
    ['up to date when newer than this web build', { name: '1.3', code: 4 }, '1.3 · Up to date'],
    ['behind', { name: '1.1', code: 2 }, '1.1 · Update available: 1.2'],
    ['too old to say', null, 'Older version, update needed'],
  ])('shows both versions in the Android app: %s (MT-205)', async (_, installed, text) => {
    m.android = true
    m.installed = installed
    await loaded()
    expect(await screen.findByText(`Android app version: ${text}`)).toBeTruthy()
    expect(screen.getByText('Web app version: 2026-12-24 (abc1234)')).toBeTruthy()
  })

  it('shows the Android lock-screen and battery tip', async () => {
    m.deviceState.state = 'on'
    await loaded()
    expect(screen.getByText(/lock screen/)).toBeTruthy()
    expect(screen.getByText(/Unrestricted/)).toBeTruthy()
  })

  it('hides the Android tip when the browser cannot receive notifications', async () => {
    m.deviceState.state = 'unsupported'
    await loaded()
    expect(screen.queryByText(/Unrestricted/)).toBeNull()
    expect(screen.queryByText(/lock screen/)).toBeNull()
  })

  it('sends a local test notification', async () => {
    m.deviceState.state = 'on'
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Send test notification' }))
    await waitFor(() => expect(m.showNotification).toHaveBeenCalledWith('Test', expect.any(Object)))
  })

  it('asks to set battery use to Unrestricted while the phone restricts the app (MT-152)', async () => {
    m.deviceState.state = 'on'
    m.restricted = true
    await loaded()
    fireEvent.click(await screen.findByRole('button', { name: 'Set to Unrestricted' }))
    expect(m.allowBackgroundUse).toHaveBeenCalled()
  })

  it.each([
    ['unrestricted already', 'on', false],
    ['reminders off', 'off', true],
  ])('no battery use row with %s', async (_, state, restricted) => {
    m.deviceState.state = state
    m.restricted = restricted
    await loaded()
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByRole('button', { name: 'Set to Unrestricted' })).toBeNull()
  })

  it('shows the Android battery tip', async () => {
    await loaded()
    expect(screen.getByText(/Unrestricted/)).toBeTruthy()
  })

  it('guest sees Create profile and Sign in with the left-behind warning', async () => {
    asUser({ is_anonymous: true, email: undefined })
    await loaded()
    expect(screen.getByText('Guest')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'x@y.z' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect((await screen.findByRole('alert')).textContent).toContain('left behind')
  })

  it('guest can open the create-profile form', async () => {
    asUser({ is_anonymous: true })
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    expect(screen.getByLabelText('Email')).toBeTruthy()
  })

  it('opens the create-profile form directly from the guest banner link', async () => {
    asUser({ is_anonymous: true })
    renderSettings('/settings?account=create')
    expect(await screen.findByLabelText('Email')).toBeTruthy()
    expect(screen.getByText('At least 8 characters.')).toBeTruthy()
  })

  it('signed-in user can sign out', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(m.signOut).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('sign-out with pending changes asks in the app dialog before clearing', async () => {
    m.unsynced.mockResolvedValueOnce(2)
    const confirm = vi.spyOn(window, 'confirm')
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const dialog = await screen.findByRole('dialog', { name: 'Sign out?' })
    expect(dialog.textContent).toContain("2 changes haven't synced and will be lost. Sign out anyway?")
    expect(confirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(m.signOut).not.toHaveBeenCalled()
  })

  it('sign-out with pending changes proceeds when confirmed', async () => {
    m.unsynced.mockResolvedValueOnce(1)
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const dialog = await screen.findByRole('dialog', { name: 'Sign out?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(m.signOut).toHaveBeenCalled())
  })

  it('shows the password form when the password is not set yet', async () => {
    asUser({ email_confirmed_at: '2026-01-01', user_metadata: {} })
    m.getProfile.mockResolvedValue({ ...profile, password_set: false })
    await loaded()
    expect(await screen.findByRole('button', { name: 'Set your password' })).toBeTruthy()
  })

  it('applies only the latest of two out-of-order saves', async () => {
    let first!: (v: unknown) => void
    m.updateProfile.mockImplementationOnce(() => new Promise((r) => (first = r)))
    await loaded()
    fireEvent.change(screen.getByLabelText(/Snooze length/), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('switch', { name: /suggestions/i }))
    await waitFor(() => expect(m.updateProfile).toHaveBeenCalledTimes(2))
    await waitFor(() => expect((screen.getByRole('switch', { name: /suggestions/i }) as HTMLInputElement).checked).toBe(false))
    first({ ...profile, snooze_minutes: 30, suggestions_enabled: true }) // stale row resolves last
    await new Promise((r) => setTimeout(r, 20))
    expect((screen.getByRole('switch', { name: /suggestions/i }) as HTMLInputElement).checked).toBe(false)
  })

  it('ignores a second device toggle click while one is pending', async () => {
    let done!: (v: string) => void
    m.enablePush.mockImplementation(() => new Promise((r) => (done = r)))
    await loaded()
    const sw = screen.getByRole('switch', { name: /on this device/i }) as HTMLInputElement
    fireEvent.click(sw)
    fireEvent.click(sw)
    expect(m.enablePush).toHaveBeenCalledTimes(1)
    expect(sw.disabled).toBe(true)
    done('ok')
    await waitFor(() => expect(sw.disabled).toBe(false))
  })

  it('refetches the profile when a save fails so the UI shows server truth', async () => {
    m.updateProfile.mockRejectedValueOnce(new Error('regenerate failed'))
    m.getProfile.mockResolvedValueOnce(profile).mockResolvedValueOnce({ ...profile, time_zone: 'Europe/London' })
    await loaded()
    fireEvent.change(screen.getByLabelText(/Time zone/), { target: { value: 'America/Vancouver' } })
    await screen.findByRole('alert')
    await waitFor(() => expect((screen.getByLabelText(/Time zone/) as HTMLSelectElement).value).toBe('Europe/London'))
    expect(m.getProfile).toHaveBeenCalledTimes(2)
  })

  it('shows an error with Retry when the profile cannot load', async () => {
    m.getProfile.mockRejectedValueOnce(new Error('offline'))
    renderSettings()
    expect((await screen.findByRole('alert')).textContent).toContain('offline')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByLabelText(/Snooze length/)).toBeTruthy()
  })

  describe('delete profile', () => {
    const open = async () => {
      await loaded()
      fireEvent.click(screen.getByRole('button', { name: 'Delete profile' }))
    }

    it('sits in a separate danger section', async () => {
      await loaded()
      const section = screen.getByRole('region', { name: 'Danger zone' })
      expect(section.contains(screen.getByRole('button', { name: 'Delete profile' }))).toBe(true)
    })

    it('moves focus into the dialog, keeps Tab inside, and returns focus on Escape', async () => {
      await open()
      const dialog = screen.getByRole('dialog', { name: 'Delete profile?' })
      const input = screen.getByLabelText('Type DELETE to confirm')
      expect(document.activeElement).toBe(input)
      const cancel = screen.getByRole('button', { name: 'Cancel' })
      cancel.focus()
      fireEvent.keyDown(cancel, { key: 'Tab' })
      expect(document.activeElement).toBe(input)
      fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(cancel)
      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete profile' })))
    })

    it('requires typing DELETE, then deletes and signs out', async () => {
      await open()
      const confirm = screen.getByRole('button', { name: 'Delete my profile' }) as HTMLButtonElement
      expect(confirm.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delete' } })
      expect(confirm.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
      expect(confirm.disabled).toBe(false)
      fireEvent.click(confirm)
      await waitFor(() => expect(m.signOut).toHaveBeenCalled())
      expect(m.invoke).toHaveBeenCalledWith('delete-account')
    })

    it('surfaces an error and does not sign out', async () => {
      m.invoke.mockResolvedValue({ data: null, error: new Error('boom') })
      await open()
      fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
      fireEvent.click(screen.getByRole('button', { name: 'Delete my profile' }))
      expect((await screen.findByRole('alert')).textContent).toContain('boom')
      expect(m.signOut).not.toHaveBeenCalled()
    })

    it('falls back to a local sign-out when the server-side one fails', async () => {
      m.signOut.mockRejectedValueOnce(new Error('user gone'))
      await open()
      fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
      fireEvent.click(screen.getByRole('button', { name: 'Delete my profile' }))
      await waitFor(() => expect(m.localSignOut).toHaveBeenCalledWith({ scope: 'local' }))
    })
  })

  describe('sections', () => {
    const headings = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    const inSection = (name: string, el: HTMLElement) => screen.getByRole('region', { name }).contains(el)

    it('groups settings into five sections, danger zone last', async () => {
      await loaded()
      expect(headings()).toEqual(['Reminders & dose times', 'Medications', 'About', 'Account', 'Danger zone'])
    })

    it('keeps every reminder setting, time zone included, in one section', async () => {
      m.deviceState.state = 'on'
      await loaded()
      const r = 'Reminders & dose times'
      expect(inSection(r, screen.getByRole('switch', { name: /on this device/i }))).toBe(true)
      expect(inSection(r, screen.getByRole('button', { name: 'Send test notification' }))).toBe(true)
      expect(inSection(r, screen.getByLabelText(/Snooze length/))).toBe(true)
      expect(inSection(r, screen.getByLabelText(/Time zone/))).toBe(true)
      expect(inSection(r, screen.getByText(/On Android/))).toBe(true)
    })

    it('puts suggestions and export under Medications, email, sign out and nickname under Account', async () => {
      await loaded()
      expect(inSection('Medications', screen.getByRole('switch', { name: /suggestions/i }))).toBe(true)
      expect(inSection('Medications', screen.getByRole('button', { name: /Export med plan/ }))).toBe(true)
      expect(inSection('Account', screen.getByText('a@b.c'))).toBe(true)
      expect(inSection('Account', screen.getByRole('button', { name: 'Sign out' }))).toBe(true)
      expect(inSection('Account', screen.getByLabelText(/Nickname/))).toBe(true)
    })

    it('shows a guest Create profile and Sign in under Account', async () => {
      asUser({ is_anonymous: true, email: undefined })
      await loaded()
      expect(inSection('Account', screen.getByRole('button', { name: 'Create profile' }))).toBe(true)
      expect(inSection('Account', screen.getByRole('button', { name: 'Sign in' }))).toBe(true)
    })
  })

  it('exports the plan as medtracker-plan.csv via a blob URL', async () => {
    const create = vi.fn(() => 'blob:x')
    const revoke = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
    const names: string[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: /Export med plan/ }))
    await waitFor(() => expect(names).toEqual(['medtracker-plan.csv']))
    expect(create).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:x'))
    expect(m.shareFile).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it('shares the plan as a file in the Android app, whose WebView ignores downloads', async () => {
    m.canShare = true
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click')
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: /Export med plan/ }))
    await waitFor(() => expect(m.shareFile).toHaveBeenCalledWith('medtracker-plan.csv', expect.stringMatching(/^﻿name,/)))
    expect(click).not.toHaveBeenCalled()
    click.mockRestore()
  })
})
