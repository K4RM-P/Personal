import type { PrismaClient } from '@prisma/client'
import { isSuggestionDue } from '../../shared/ordering'
import { getSetting, setSetting } from '../db/queries/settingsQueries'
import { log } from '../logging/logger'
import { recoverStuckSending, runDailySuggestions } from './poService'
import { ensureDefaultSuppliers } from './suppliers'

const localDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * Daily suggestion job (default 21:30, after closing). Marks the day as done BEFORE running
 * so a crash can never loop it, and a failure is logged rather than retried blindly.
 */
export function initOrderingScheduler(
  db: PrismaClient,
  notify: (text: string) => void
): () => void {
  void ensureDefaultSuppliers(db).catch(() => undefined)
  void recoverStuckSending(db).catch((e) =>
    log('ERROR', { source: 'ordering.recover', message: String(e) })
  )
  let running = false
  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      const now = new Date()
      const [time, last] = await Promise.all([
        getSetting(db, 'ordering.suggestTime'),
        getSetting(db, 'ordering.lastSuggestRun')
      ])
      if (!isSuggestionDue(now, time, last)) return
      await setSetting(db, 'ordering.lastSuggestRun', localDate(now))
      const { notice } = await runDailySuggestions(db, now)
      if (notice) notify(notice)
    } catch (e) {
      log('ERROR', {
        source: 'ordering.daily',
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), 60_000)
  timer.unref?.()
  setTimeout(() => void tick(), 15_000).unref?.()
  return () => clearInterval(timer)
}
