import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'

// Runs before each test file. Test files run in parallel, and several migrate and write to
// DATABASE_URL, so each gets its own database; sharing one gives "database is locked" on
// slower machines. The parent folder is created by vitest.config.ts.
const root = process.env.VITEST_DB_DIR
if (!root) throw new Error('VITEST_DB_DIR is not set (see vitest.config.ts)')
process.env.DATABASE_URL = `file:${join(mkdtempSync(join(root, 'file-')), 'vitest.db')}`
