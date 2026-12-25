import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ plugin: true, get: vi.fn() }))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => h.plugin },
  registerPlugin: () => ({ get: h.get }),
}))

const { installedAndroidVersion } = await import('./appVersion')

beforeEach(() => {
  vi.clearAllMocks()
  h.plugin = true
  h.get.mockResolvedValue({ name: '1.1', code: 2 })
})

describe('installedAndroidVersion', () => {
  it('returns what the APK reports', async () => {
    expect(await installedAndroidVersion()).toEqual({ name: '1.1', code: 2 })
  })

  it('is null on an older APK, without calling the missing plugin', async () => {
    h.plugin = false
    expect(await installedAndroidVersion()).toBeNull()
    expect(h.get).not.toHaveBeenCalled()
  })

  it('is null when the native call fails', async () => {
    h.get.mockRejectedValue(new Error('gone'))
    expect(await installedAndroidVersion()).toBeNull()
  })
})
