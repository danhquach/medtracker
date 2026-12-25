// Android app updates through Obtainium (MT-217): it downloads and installs, this app only opens it.
import { Capacitor, registerPlugin } from '@capacitor/core'

const Obtainium = registerPlugin<{ checkForUpdate(): Promise<void> }>('Obtainium')

/** False on an APK built before MT-217: the live-site app runs new web code on whatever APK is installed. */
export const canOpenObtainium = (): boolean => Capacitor.isPluginAvailable('Obtainium')

/** Opens Obtainium and has it check this app for an update. Rejects when it isn't installed. */
export const checkInObtainium = (): Promise<void> => Obtainium.checkForUpdate()
