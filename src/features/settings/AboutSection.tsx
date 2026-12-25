import { useEffect, useState } from 'react'
import { Button } from '../../components/Button'
import { Notice } from '../../components/layout'
import { errorText } from '../../lib/errorText'
import { installedAndroidVersion, isAndroidApp, type AndroidVersion } from '../../native/appVersion'
import { canOpenObtainium, checkInObtainium } from '../../native/obtainium'
import { PRODUCT_DATA } from '../dinLookup/dataVersion'

// Set by vite.config.ts at build time, so they describe the running build and work offline.
const BUILT_AT = new Date(import.meta.env.VITE_BUILT_AT as string)
const COMMIT = import.meta.env.VITE_COMMIT as string
const LATEST_ANDROID: AndroidVersion = {
  name: import.meta.env.VITE_ANDROID_VERSION_NAME as string,
  code: Number(import.meta.env.VITE_ANDROID_VERSION_CODE),
}

const OBTAINIUM_SETUP = 'https://github.com/danhquach/medtracker#install-for-reminders'

const builtOn = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(BUILT_AT)

const isBehind = (installed: AndroidVersion | null) => !installed || installed.code < LATEST_ANDROID.code

function androidText(installed: AndroidVersion | null): string {
  if (!installed) return 'Older version, update needed'
  if (isBehind(installed)) return `${installed.name} · Update available: ${LATEST_ANDROID.name}`
  return `${installed.name} · Up to date`
}

export default function AboutSection() {
  const [installed, setInstalled] = useState<AndroidVersion | null | undefined>(undefined) // undefined: not known yet, or not the Android app
  const [updateError, setUpdateError] = useState<string | null>(null)

  useEffect(() => {
    if (!isAndroidApp()) return
    let alive = true
    void installedAndroidVersion().then((v) => alive && setInstalled(v))
    return () => {
      alive = false
    }
  }, [])

  return (
    <section className="settings-group" aria-labelledby="st-about">
      <h3 id="st-about">About</h3>
      <p className="muted">
        Web app version: {builtOn} ({COMMIT})
      </p>
      {installed !== undefined && <p className="muted">Android app version: {androidText(installed)}</p>}
      {installed !== undefined && isBehind(installed) && (
        <>
          {canOpenObtainium() ? (
            <Button
              onClick={() => {
                setUpdateError(null)
                checkInObtainium().catch((e: unknown) => setUpdateError(errorText(e, 'Could not open Obtainium')))
              }}
            >
              Update in Obtainium
            </Button>
          ) : (
            <p className="muted">Open Obtainium to update.</p>
          )}
          <p className="muted">
            Obtainium not set up? <a href={OBTAINIUM_SETUP}>See the setup steps</a>
          </p>
          {updateError && <Notice tone="error">{updateError}</Notice>}
        </>
      )}
      <p className="muted">
        Product data as of {PRODUCT_DATA.generatedAt}. Contains information licensed under the Open Government Licence –
        Canada.
      </p>
    </section>
  )
}
