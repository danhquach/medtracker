import react from '@vitejs/plugin-react'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { androidVersion } from './scripts/android-version.mjs'

const base = process.env.VITE_BASE ?? '/'

// `vite --mode mock`: every import of src/lib/supabase.ts gets the in-browser fake instead.
const realClient = fileURLToPath(new URL('./src/lib/supabase.ts', import.meta.url))
const mockClient = fileURLToPath(new URL('./src/lib/supabase.mock.ts', import.meta.url))
const mockSupabase = (): Plugin => ({
  name: 'mock-supabase',
  enforce: 'pre',
  async resolveId(source, importer) {
    const resolved = await this.resolve(source, importer, { skipSelf: true })
    return resolved?.id === realClient ? mockClient : null
  },
})

// Versions shown in Settings > About (MT-205).
function versions() {
  const android = androidVersion(readFileSync(new URL('./android/app/build.gradle', import.meta.url), 'utf8'))
  const cwd = fileURLToPath(new URL('.', import.meta.url))
  const env = {
    VITE_BUILT_AT: new Date().toISOString(),
    VITE_COMMIT: execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd, encoding: 'utf8' }).trim(),
    VITE_ANDROID_VERSION_NAME: android.name,
    VITE_ANDROID_VERSION_CODE: String(android.code),
  }
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [`import.meta.env.${k}`, JSON.stringify(v)]))
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  base,
  define: versions(),
  plugins: [
    ...(mode === 'mock' ? [mockSupabase()] : []),
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false, // registered in src/lib/serviceWorker.ts (not in the bundled Android build)
      manifest: {
        name: 'MedTracker',
        short_name: 'MedTracker',
        theme_color: '#161616',
        background_color: '#161616',
        display: 'standalone',
        start_url: `${base}today`,
        scope: base,
        icons: [
          { src: `${base}icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `${base}icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        ],
      },
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,png}'] },
    }),
  ],
}))
