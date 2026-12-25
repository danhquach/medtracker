import { useEffect, useState } from 'react'
import { installedAndroidVersion, isAndroidApp, type AndroidVersion } from '../../native/appVersion'
import { PRODUCT_DATA } from '../dinLookup/dataVersion'

// Set by vite.config.ts at build time, so they describe the running build and work offline.
const BUILT_AT = new Date(import.meta.env.VITE_BUILT_AT as string)
const COMMIT = import.meta.env.VITE_COMMIT as string
const LATEST_ANDROID: AndroidVersion = {
  name: import.meta.env.VITE_ANDROID_VERSION_NAME as string,
  code: Number(import.meta.env.VITE_ANDROID_VERSION_CODE),
}

const builtOn = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(BUILT_AT)

function androidText(installed: AndroidVersion | null): string {
  if (!installed) return 'Older version, update needed'
  if (installed.code < LATEST_ANDROID.code) return `${installed.name} · Update available: ${LATEST_ANDROID.name}`
  return `${installed.name} · Up to date`
}

export default function AboutSection() {
  const [installed, setInstalled] = useState<AndroidVersion | null | undefined>(undefined) // undefined: not known yet, or not the Android app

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
      <p className="muted">
        Product data as of {PRODUCT_DATA.generatedAt}. Contains information licensed under the Open Government Licence –
        Canada.
      </p>
    </section>
  )
}
