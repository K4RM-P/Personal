import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { runCli } from './helpers/runCli'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as net from 'net'
import {
  buildDrawerBytes,
  DEFAULT_DRAWER_CONFIG,
  parseHexBytes,
  shouldOpenForRefund,
  shouldOpenForSale,
  shouldOpenForTabPayment
} from '../shared/drawer'
import {
  buildSerialCall,
  buildSpoolerCall,
  openDrawer,
  setPlatformForTests,
  setPowerShellRunnerForTests,
  type PowerShellCall
} from '../main/hardware/cashDrawer'
import { drawerAfterSale } from '../main/hardware/drawerTriggers'
import { getNoSaleOpens } from '../main/hardware/drawerQueries'
import {
  getDrawerConfig,
  saveDrawerConfig,
  savePrinterConfig
} from '../main/db/queries/settingsQueries'
import { openNoSale } from '../main/ipc/drawerHandlers'
import { setPracticeMode } from '../main/practice/practice'
import { wipeAllData } from '../main/db/queries/dangerZoneQueries'

vi.mock('../main/customerDisplay/slideMediaStore', () => ({ deleteAllSlideMedia: async () => {} }))

const url = `file:${join(mkdtempSync(join(tmpdir(), 'vantis-drawer-')), 'drawer.db')}`
const db = new PrismaClient({ datasources: { db: { url } } })

beforeAll(() => {
  runCli(['prisma', 'migrate', 'deploy'], {
    stdio: 'ignore',
    env: { ...process.env, DATABASE_URL: url }
  })
}, 60_000)
beforeEach(async () => {
  await wipeAllData(db)
  await setPracticeMode(db, false, { isInProgress: () => false }).catch(() => undefined)
  setPowerShellRunnerForTests(null)
  setPlatformForTests(null)
})
afterAll(async () => db.$disconnect())

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')

describe('drawer bytes', () => {
  it('ESC/POS pin 2 and pin 5', () => {
    expect(hex(buildDrawerBytes(DEFAULT_DRAWER_CONFIG))).toBe('1b700019fa')
    expect(hex(buildDrawerBytes({ ...DEFAULT_DRAWER_CONFIG, pin: 5 }))).toBe('1b700119fa')
    expect(hex(buildDrawerBytes({ ...DEFAULT_DRAWER_CONFIG, onTime: 50, offTime: 100 }))).toBe(
      '1b70003264'
    )
  })
  it('Star is BEL', () => {
    expect(hex(buildDrawerBytes({ ...DEFAULT_DRAWER_CONFIG, command: 'star' }))).toBe('07')
  })
  it('custom hex, valid and invalid', () => {
    const custom = { ...DEFAULT_DRAWER_CONFIG, command: 'custom' as const }
    expect(hex(buildDrawerBytes({ ...custom, customHex: '1B 70 00 19 FA' }))).toBe('1b700019fa')
    expect(parseHexBytes('0x1b,0x70:00')).toEqual([0x1b, 0x70, 0x00])
    expect(() => parseHexBytes('')).toThrow(/Enter/)
    expect(() => parseHexBytes('1B7')).toThrow(/pairs/)
    expect(() => parseHexBytes('ZZ')).toThrow(/0 to 9/)
    expect(() => parseHexBytes('00'.repeat(40))).toThrow(/too long/)
  })
})

describe('PowerShell calls', () => {
  const nasty = `Star "TSP143" O'Brien; Remove-Item C:\\ -Recurse $(calc) \`n é日本語`
  it('keeps the printer name out of the script and arguments', () => {
    const call = buildSpoolerCall(nasty, Uint8Array.from([0x1b, 0x70, 0, 0x19, 0xfa]))
    expect(call.file).toBe('powershell.exe')
    expect(call.args.slice(0, 5)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand'
    ])
    const script = Buffer.from(call.args[5], 'base64').toString('utf16le')
    expect(call.args.join(' ')).not.toContain('Remove-Item')
    expect(script).not.toContain('Remove-Item')
    expect(script).not.toContain('TSP143')
    expect(script).toContain('"RAW"')
    expect(script).toContain('WritePrinter')
    expect(call.env.VANTIS_DRAWER_PRINTER).toBe(nasty) // arrives untouched, as data
    expect(Buffer.from(call.env.VANTIS_DRAWER_BYTES, 'base64').toString('hex')).toBe('1b700019fa')
  })
  it('serial call passes port and baud as data too', () => {
    const call = buildSerialCall('COM3', 9600, Uint8Array.from([7]))
    expect(call.env).toMatchObject({ VANTIS_DRAWER_PORT: 'COM3', VANTIS_DRAWER_BAUD: '9600' })
    expect(Buffer.from(call.args[5], 'base64').toString('utf16le')).not.toContain('COM3')
  })
  it('sends raw bytes to a SYSTEM printer on Windows and says Windows only elsewhere', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: nasty })
    const calls: PowerShellCall[] = []
    setPowerShellRunnerForTests(async (c) => void calls.push(c))
    setPlatformForTests('win32')
    expect((await openDrawer('test', { db })).ok).toBe(true)
    expect(calls[0].env.VANTIS_DRAWER_PRINTER).toBe(nasty)
    setPlatformForTests('darwin')
    const mac = await openDrawer('test', { db })
    expect(mac).toMatchObject({ ok: false })
    expect(mac.message).toMatch(/Windows only/)
  })
})

describe('network printer (local TCP server)', () => {
  async function withServer<T>(
    run: (port: number, received: () => Buffer) => Promise<T>
  ): Promise<T> {
    const chunks: Buffer[] = []
    const server = net.createServer((s) => s.on('data', (d) => chunks.push(d)))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      return await run((server.address() as net.AddressInfo).port, () => Buffer.concat(chunks))
    } finally {
      server.close()
    }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100))

  it('delivers the exact bytes for pin 2, pin 5 and Star', async () => {
    await withServer(async (port, received) => {
      await savePrinterConfig(db, { type: 'NETWORK', ipAddress: '127.0.0.1', port })
      expect(await getDrawerConfig(db)).toMatchObject({ connection: 'printer' }) // default for a network printer
      expect((await openDrawer('test', { db })).ok).toBe(true)
      await saveDrawerConfig(db, { pin: 5 })
      await openDrawer('test', { db })
      await saveDrawerConfig(db, { command: 'star' })
      await openDrawer('test', { db })
      await settle()
      expect(received().toString('hex')).toBe('1b700019fa' + '1b700119fa' + '07')
    })
    expect(await db.drawerEvent.count({ where: { reason: 'test', ok: true } })).toBe(3)
  })

  it('reports an unreachable printer without throwing, and logs it', async () => {
    await savePrinterConfig(db, { type: 'NETWORK', ipAddress: '127.0.0.1', port: 1 })
    const r = await openDrawer('cash sale', { db, announceFailure: false })
    expect(r.ok).toBe(false)
    const [event] = await db.drawerEvent.findMany()
    expect(event).toMatchObject({ reason: 'cash sale', ok: false })
    expect(event.transport).toContain('127.0.0.1:1')
  })
})

describe('no drawer, practice and defaults', () => {
  it('a PDF printer means no drawer connected', async () => {
    expect(await getDrawerConfig(db)).toMatchObject({
      connection: 'none',
      command: 'escpos',
      pin: 2,
      openOn: 'cash'
    })
    expect(await openDrawer('test', { db, announceFailure: false })).toEqual({
      ok: false,
      message: 'No drawer connected.'
    })
  })
  it('never opens for practice sales, but the Test button still works', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'P' })
    const calls: PowerShellCall[] = []
    setPowerShellRunnerForTests(async (c) => void calls.push(c))
    setPlatformForTests('win32')
    await setPracticeMode(db, true, { isInProgress: () => false })
    const sale = await openDrawer('cash sale', { db })
    expect(sale.ok).toBe(false)
    expect(calls).toHaveLength(0)
    expect(await db.drawerEvent.count()).toBe(0)
    expect((await openDrawer('test', { db })).ok).toBe(true)
    expect(calls).toHaveLength(1)
  })
  it('rejects bad settings with plain messages', async () => {
    await expect(saveDrawerConfig(db, { command: 'custom', customHex: 'XYZ' })).rejects.toThrow(
      /0 to 9/
    )
    await expect(saveDrawerConfig(db, { onTime: 300 })).rejects.toThrow(/0 to 255/)
  })
})

describe('when the drawer opens', () => {
  const base = { openOn: 'cash' as const, practice: false }
  const cash = { method: 'CASH', amountCents: 500 }
  const card = { method: 'CARD', amountCents: 500 }
  it('cash only', () => {
    expect(shouldOpenForSale({ ...base, tenders: [cash] })).toBe(true)
    expect(shouldOpenForSale({ ...base, tenders: [card] })).toBe(false)
    expect(shouldOpenForSale({ ...base, tenders: [card, cash] })).toBe(true) // split
    expect(
      shouldOpenForSale({ ...base, tenders: [{ method: 'PHARMACY_CREDIT', amountCents: 5 }] })
    ).toBe(false)
  })
  it('every sale and never', () => {
    expect(shouldOpenForSale({ ...base, openOn: 'every', tenders: [card] })).toBe(true)
    expect(shouldOpenForSale({ ...base, openOn: 'never', tenders: [cash] })).toBe(false)
  })
  it('practice and unresolved terminal payments never open it', () => {
    expect(shouldOpenForSale({ ...base, practice: true, openOn: 'every', tenders: [cash] })).toBe(
      false
    )
    expect(shouldOpenForSale({ ...base, unresolvedTerminal: true, tenders: [cash] })).toBe(false)
  })
  it('refunds and tab payments', () => {
    expect(shouldOpenForRefund({ ...base, refundType: 'CASH' })).toBe(true)
    expect(shouldOpenForRefund({ ...base, refundType: 'CARD' })).toBe(false)
    expect(shouldOpenForRefund({ ...base, openOn: 'never', refundType: 'CASH' })).toBe(false)
    expect(shouldOpenForRefund({ ...base, practice: true, refundType: 'CASH' })).toBe(false)
    expect(shouldOpenForTabPayment({ ...base })).toBe(true)
    expect(shouldOpenForTabPayment({ ...base, method: 'CARD' })).toBe(false)
    expect(shouldOpenForTabPayment({ ...base, practice: true })).toBe(false)
  })
})

describe('a drawer failure never touches a sale', () => {
  it('returns at once even when the printer never answers', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'Stuck' })
    setPlatformForTests('win32')
    const hang = vi.fn(() => new Promise<void>(() => {})) // hangs forever
    setPowerShellRunnerForTests(hang)
    const started = Date.now()
    const out = drawerAfterSale(db, {
      id: 'sale-1',
      tenders: [{ method: 'CASH', amountCents: 100 }]
    })
    expect(out).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(50)
    // Let the background attempt reach the printer before the test ends and settings reset.
    await vi.waitFor(() => expect(hang).toHaveBeenCalled())
  })
  it('swallows a runner that throws', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'Broken' })
    setPlatformForTests('win32')
    setPowerShellRunnerForTests(async () => {
      throw new Error('boom')
    })
    expect(() =>
      drawerAfterSale(db, { id: 's', tenders: [{ method: 'CASH', amountCents: 1 }] })
    ).not.toThrow()
    await vi.waitFor(async () =>
      expect(await db.drawerEvent.count({ where: { ok: false } })).toBe(1)
    )
  })
  it('does not open on a card-only sale', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'P' })
    setPlatformForTests('win32')
    const run = vi.fn(async () => {})
    setPowerShellRunnerForTests(run)
    drawerAfterSale(db, { id: 's', tenders: [{ method: 'CARD', amountCents: 100 }] })
    await new Promise((r) => setTimeout(r, 100))
    expect(run).not.toHaveBeenCalled()
  })
  it('waits while a terminal payment is unresolved', async () => {
    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'P' })
    setPlatformForTests('win32')
    const run = vi.fn(async () => {})
    setPowerShellRunnerForTests(run)
    const attempt = await db.paymentAttempt.create({
      data: {
        idempotencyKey: 'k1',
        kind: 'CHARGE',
        provider: 'x',
        registerId: 'r',
        orderRef: 'o',
        amountCents: 100,
        state: 'UNKNOWN'
      }
    })
    drawerAfterSale(db, {
      id: 's',
      tenders: [
        { method: 'CARD', amountCents: 100, paymentAttemptId: attempt.id },
        { method: 'CASH', amountCents: 100 }
      ]
    })
    await new Promise((r) => setTimeout(r, 100))
    expect(run).not.toHaveBeenCalled()
  })
})

describe('no sale', () => {
  it('needs a manager and is logged', async () => {
    const cashier = await db.user.create({
      data: { fullName: 'Cass', passwordHash: 'x', role: 'CASHIER' }
    })
    const manager = await db.user.create({
      data: { fullName: 'Mo', passwordHash: 'x', role: 'MANAGER' }
    })
    expect(await openNoSale(db, { managerId: cashier.id })).toMatchObject({ ok: false })
    expect(await openNoSale(db, {})).toMatchObject({ ok: false })
    expect(await db.drawerEvent.count()).toBe(0)

    await savePrinterConfig(db, { type: 'SYSTEM', deviceName: 'P' })
    setPlatformForTests('win32')
    setPowerShellRunnerForTests(async () => {})
    const r = await openNoSale(db, { managerId: manager.id, reason: 'make change' })
    expect(r.ok).toBe(true)
    const [event] = await db.drawerEvent.findMany()
    expect(event).toMatchObject({ reason: 'no sale', ok: true })
    expect(event.note).toBe('Approved by Mo. make change')

    const rows = await getNoSaleOpens(
      db,
      new Date(Date.now() - 60_000),
      new Date(Date.now() + 60_000)
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].opens).toBe(1)
  })
})
