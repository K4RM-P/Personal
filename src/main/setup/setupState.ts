/** First-run setup state, stored in the generic Setting table. */
import type { PrismaClient } from '@prisma/client'
import {
  initialSetupState,
  parseSetupState,
  type SetupState,
  type SetupStatus
} from '../../shared/setup'
import { getSetting, setSetting } from '../db/queries/settingsQueries'
import { getSession, requireManager } from '../auth/session'

const KEY = 'setup.state'

/** An install that already holds a user, product or sale was set up before this feature. */
export async function isExistingInstall(db: PrismaClient): Promise<boolean> {
  const [users, products, sales] = await Promise.all([
    db.user.count(),
    db.product.count(),
    db.transaction.count()
  ])
  return users + products + sales > 0
}

/**
 * Decided once, on the first launch that knows about setup, and then remembered. A fresh install
 * that closes the app halfway (owner account or products already created) keeps its saved state.
 */
export async function ensureSetupState(db: PrismaClient): Promise<SetupState> {
  const saved = parseSetupState(await getSetting(db, KEY))
  if (saved) return saved
  const state: SetupState = (await isExistingInstall(db))
    ? { completed: true, current: 'done', steps: {} }
    : initialSetupState()
  await setSetting(db, KEY, JSON.stringify(state))
  return state
}

export async function getSetupStatus(db: PrismaClient): Promise<SetupStatus> {
  return { state: await ensureSetupState(db), hasUsers: (await db.user.count()) > 0 }
}

export async function saveSetupState(db: PrismaClient, next: SetupState): Promise<SetupState> {
  const parsed = parseSetupState(JSON.stringify(next))
  if (!parsed) throw new Error('Setup progress could not be saved.')
  const current = await ensureSetupState(db)
  // Once finished, setup stays finished.
  const state = { ...parsed, completed: current.completed || parsed.completed }
  await setSetting(db, KEY, JSON.stringify(state))
  return state
}

/**
 * The license key and pharmacy details come before the owner account exists, so those calls are
 * allowed with no session only while a fresh install has no users at all.
 */
export async function requireManagerOrFreshSetup(db: PrismaClient): Promise<void> {
  if (getSession()) {
    requireManager()
    return
  }
  if ((await db.user.count()) === 0 && !(await ensureSetupState(db)).completed) return
  requireManager()
}
