import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// Several integration tests run `prisma migrate deploy` against whatever DATABASE_URL is set
// and write real rows. Point them at a throwaway absolute-path DB so tests never touch a
// developer's dev.db, and so CI (which has no .env at all) works.
const testDbDir = mkdtempSync(join(tmpdir(), 'vantis-vitest-'))

export default defineConfig({
  test: {
    // Only this repo's tests. Local .claude/worktrees copies must never be picked up.
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '.claude/**', 'dist/**', 'out/**'],
    env: { DATABASE_URL: `file:${join(testDbDir, 'vitest.db')}` }
  }
})
