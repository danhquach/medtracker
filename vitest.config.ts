import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    // Unit tests never reach Supabase; placeholders let the client module load
    // where no .env.local exists (CI).
    env: {
      VITE_SUPABASE_URL: 'http://localhost:54321',
      VITE_SUPABASE_ANON_KEY: 'unit-test-anon-key',
      VITE_VAPID_PUBLIC_KEY: 'unit-test-vapid-key',
      VITE_BUILT_AT: '2026-12-24T17:00:00.000Z',
      VITE_COMMIT: 'abc1234',
      VITE_ANDROID_VERSION_NAME: '1.2',
      VITE_ANDROID_VERSION_CODE: '3',
    },
    include: [
      'src/**/*.test.{ts,tsx}',
      'scripts/*.test.ts',
      'supabase/functions/_shared/{refill,actionToken,pushPolicy,reminderRun,reminderCheck,reminderAct}.test.ts',
    ],
  },
})
