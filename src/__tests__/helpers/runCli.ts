import { execFileSync, type ExecFileSyncOptions } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Runs a locally installed CLI (`runCli(['prisma', 'db', 'push'])`) with the current Node binary.
 * Not `npx`: on Windows that is a .cmd file, which execFileSync cannot start (ENOENT).
 */
export function runCli([name, ...args]: string[], options: ExecFileSyncOptions = {}): void {
  const pkgDir = join(process.cwd(), 'node_modules', name)
  const { bin } = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf-8')) as {
    bin: string | Record<string, string>
  }
  const script = typeof bin === 'string' ? bin : bin[name]
  execFileSync(process.execPath, [join(pkgDir, script), ...args], { stdio: 'pipe', ...options })
}
