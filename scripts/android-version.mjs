// Android app version (MT-205). android/app/build.gradle is the one place it is set: Android's app info
// reads it, and the web build copies it in so Settings > About can tell whether the installed APK is the latest.
// CI runs this on every PR and fails when a change needs a new APK but the version didn't go up:
//   node scripts/android-version.mjs <base commit>
// The release job (MT-206) asks for the version name:
//   node scripts/android-version.mjs --name
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const GRADLE = 'android/app/build.gradle'
const PLUGINS = 'android/capacitor.settings.gradle'

/** The version set in build.gradle: `code` orders versions, `name` is what people see. */
export function androidVersion(gradle) {
  const code = /^\s*versionCode\s+(\d+)\s*$/m.exec(gradle)?.[1]
  const name = /^\s*versionName\s+"(\d+(?:\.\d+)*)"\s*$/m.exec(gradle)?.[1]
  if (!code || !name) throw new Error(`No versionCode or versionName found in ${GRADLE}`)
  return { code: Number(code), name }
}

/** npm packages whose Android code is compiled into the APK. */
const nativePackages = (settingsGradle) => new Set([...settingsGradle.matchAll(/node_modules\/((?:@[^/]+\/)?[^/']+)/g)].map((m) => m[1]))

const isNativeFile = (path) =>
  /^(android\/|android-shell\/|capacitor\.config\.ts$|patches\/@capacitor\+)/.test(path) &&
  !/^android\/app\/src\/(test|androidTest)\/|\.gitignore$/.test(path)

/** What in this change ends up in the APK. Each side: { gradle, plugins, pkg }. */
export function nativeChanges(files, base, head) {
  const bumped = [...nativePackages(head.plugins)].filter((p) => base.pkg.dependencies?.[p] !== head.pkg.dependencies?.[p])
  return [...files.filter(isNativeFile), ...bumped]
}

/** Why the change can't merge, or null. */
export function versionProblem(files, base, head) {
  const changes = nativeChanges(files, base, head)
  const from = androidVersion(base.gradle)
  const to = androidVersion(head.gradle)
  if (!changes.length || (to.code > from.code && to.name !== from.name)) return null
  return (
    `This change needs a new Android app (${changes.join(', ')}), but its version didn't go up. ` +
    `Raise both versionCode (now ${to.code}, was ${from.code}) and versionName (now "${to.name}", was "${from.name}") in ${GRADLE}.`
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--name') {
    console.log(androidVersion(readFileSync(new URL(`../${GRADLE}`, import.meta.url), 'utf8')).name)
    process.exit()
  }
  const base = process.argv[2]
  if (!base) throw new Error('Usage: node scripts/android-version.mjs <base commit>')
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const side = (read) => ({ gradle: read(GRADLE), plugins: read(PLUGINS), pkg: JSON.parse(read('package.json')) })
  const problem = versionProblem(
    git('diff', '--name-only', '--no-renames', base).split('\n').filter(Boolean),
    side((path) => git('show', `${base}:${path}`)),
    side((path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')),
  )
  if (problem) {
    console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${problem}`)
    process.exit(1)
  }
  console.log('Android version OK')
}
