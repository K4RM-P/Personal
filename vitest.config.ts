import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// Several integration tests run `prisma migrate deploy` against whatever DATABASE_URL is set
// and write real rows. Point them at throwaway absolute-path DBs so tests never touch a
// developer's dev.db, and so CI (which has no .env at all) works. helpers/isolateDatabase.ts
// then gives each test file its own database inside this folder.
const testDbDir = mkdtempSync(join(tmpdir(), 'vantis-vitest-'))

export default defineConfig({
  test: {
    // Only this repo's tests. Local .claude/worktrees copies must never be picked up.
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '.claude/**', 'dist/**', 'out/**'],
    setupFiles: ['src/__tests__/helpers/isolateDatabase.ts'],
    env: { VITEST_DB_DIR: testDbDir, DATABASE_URL: `file:${join(testDbDir, 'vitest.db')}` },
    // The integration tests build real SQLite databases, which is slow on Windows CI runners.
    testTimeout: 60_000,
    hookTimeout: 120_000
  }
})
