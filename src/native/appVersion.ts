// The installed Android app's own version (MT-205). The live-site app runs new web code on whatever APK is
// installed, so the APK reports its version and the web build carries the latest one to compare it with.
import { Capacitor, registerPlugin } from '@capacitor/core'

export type AndroidVersion = { name: string; code: number }

const AppVersion = registerPlugin<{ get(): Promise<AndroidVersion> }>('AppVersion')

export const isAndroidApp = (): boolean => Capacitor.isNativePlatform()

/** Opens Obtainium and has it check this app for an update (MT-217). Nothing happens when it isn't installed. */
export function checkInObtainium(): void {
  location.href = 'obtainium://refresh?id=app.medtracker.android'
}

/** Null when the APK can't say: every one built before MT-205 lacks the plugin. */
export async function installedAndroidVersion(): Promise<AndroidVersion | null> {
  if (!Capacitor.isPluginAvailable('AppVersion')) return null
  try {
    return await AppVersion.get()
  } catch {
    return null
  }
}
