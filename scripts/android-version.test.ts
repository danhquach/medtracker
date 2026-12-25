// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { androidVersion, nativeChanges, versionProblem } from './android-version.mjs'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const side = (code: number, name: string, dependencies: Record<string, string> = {}) => ({
  gradle: `defaultConfig {\n        versionCode ${code}\n        versionName "${name}"\n}`,
  plugins: read('android/capacitor.settings.gradle'),
  pkg: { dependencies },
})
const v1 = side(1, '1.0')

describe('Android version check (MT-205)', () => {
  it('reads the version from the real build.gradle', () => {
    const { code, name } = androidVersion(read('android/app/build.gradle'))
    expect(code).toBeGreaterThan(1)
    expect(name).toMatch(/^\d+\.\d+$/)
  })

  it('fails loudly when the version is missing', () => {
    expect(() => androidVersion('android {}')).toThrow(/versionCode/)
    expect(() => androidVersion('versionCode 2\nversionName "1.1-beta"')).toThrow(/versionName/)
  })

  it('lets a web-only change through without a new version', () => {
    expect(versionProblem(['src/App.tsx', 'package.json', 'README.md'], v1, v1)).toBeNull()
  })

  it.each([
    'android/app/src/main/AndroidManifest.xml',
    'android/variables.gradle',
    'android-shell/offline.html',
    'capacitor.config.ts',
    'patches/@capacitor+local-notifications+8.3.1.patch',
  ])('a change to %s needs a new version', (file) => {
    expect(versionProblem([file], v1, v1)).toContain(file)
    expect(versionProblem([file], v1, side(2, '1.1'))).toBeNull()
  })

  it('needs both numbers: Android orders by the code, people read the name', () => {
    const file = ['android/variables.gradle']
    expect(versionProblem(file, v1, side(2, '1.0'))).toContain('versionName')
    expect(versionProblem(file, v1, side(1, '1.1'))).toContain('versionCode')
    expect(versionProblem(file, side(3, '1.2'), side(2, '1.1'))).not.toBeNull()
  })

  it('ignores Android files that are not in the APK', () => {
    const files = ['android/app/src/test/java/A.java', 'android/app/src/androidTest/java/B.java', 'android/.gitignore']
    expect(nativeChanges(files, v1, v1)).toEqual([])
  })

  it('a plugin update needs a new version; a web package or the Capacitor CLI does not', () => {
    const pkgs = { '@capacitor/android': '8.7.1', '@capacitor/share': '8.0.3', '@capacitor/cli': '8.7.1', react: '19.0.0' }
    const base = side(1, '1.0', pkgs)
    expect(nativeChanges(['package.json'], base, side(1, '1.0', { ...pkgs, react: '19.1.0', '@capacitor/cli': '8.7.2' }))).toEqual([])
    expect(nativeChanges(['package.json'], base, side(1, '1.0', { ...pkgs, '@capacitor/share': '8.0.4' }))).toEqual(['@capacitor/share'])
    expect(nativeChanges(['package.json'], base, side(1, '1.0', { ...pkgs, '@capacitor/android': '8.7.2' }))).toEqual(['@capacitor/android'])
  })
})
