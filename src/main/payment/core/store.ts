/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import type { PrismaClient } from '@prisma/client'
import type { AttemptKind, CardKind, TxnState } from './types'

export interface AttemptRecord {
  id: number
  idempotencyKey: string
  kind: AttemptKind
  provider: string
  terminalId: string | null
  registerId: string
  orderRef: string
  amountCents: number
  surchargeCents: number
  expectedCardType: 'CREDIT' | 'DEBIT' | null
  state: TxnState
  requestRef: string | null
  providerTxnId: string | null
  parentAttemptId: number | null
  refundedCents: number
  cardPresent: boolean
  cancelRequested: boolean
  cardBrand: string | null
  cardLast4: string | null
  cardKind: CardKind | null
  entryMethod: string | null
  authCode: string | null
  emvAid: string | null
  emvAppLabel: string | null
  emvJson: string | null
  failureReason: string | null
  manualResolutionNote: string | null
  createdAt: Date
  updatedAt: Date
  completedAt: Date | null
}

export type NewAttempt = Pick<
  AttemptRecord,
  'idempotencyKey' | 'kind' | 'provider' | 'registerId' | 'orderRef' | 'amountCents'
> &
  Partial<
    Pick<
      AttemptRecord,
      'terminalId' | 'surchargeCents' | 'expectedCardType' | 'parentAttemptId' | 'cardPresent'
    >
  >

export type AttemptPatch = Partial<
  Omit<AttemptRecord, 'id' | 'idempotencyKey' | 'createdAt' | 'updatedAt'>
>

export interface AttemptEvent {
  attemptId: number
  fromState: TxnState | null
  toState: TxnState
  note?: string
  rawJson?: string
  at: Date
}

/** Persistence port. Prisma in the app, in-memory in tests. Every write is durable before returning. */
export interface AttemptStore {
  findByKey(key: string): Promise<AttemptRecord | null>
  get(id: number): Promise<AttemptRecord | null>
  insert(a: NewAttempt, now: Date): Promise<AttemptRecord>
  update(id: number, patch: AttemptPatch, now: Date): Promise<AttemptRecord>
  addEvent(e: AttemptEvent): Promise<void>
  listByStates(registerId: string, states: TxnState[]): Promise<AttemptRecord[]>
  listChildren(parentId: number): Promise<AttemptRecord[]>
  events(attemptId: number): Promise<AttemptEvent[]>
}

export class InMemoryAttemptStore implements AttemptStore {
  rows = new Map<number, AttemptRecord>()
  evs: AttemptEvent[] = []
  private seq = 0

  async findByKey(key: string): Promise<AttemptRecord | null> {
    for (const r of this.rows.values()) if (r.idempotencyKey === key) return { ...r }
    return null
  }
  async get(id: number): Promise<AttemptRecord | null> {
    const r = this.rows.get(id)
    return r ? { ...r } : null
  }
  async insert(a: NewAttempt, now: Date): Promise<AttemptRecord> {
    if (await this.findByKey(a.idempotencyKey)) throw new Error('UNIQUE idempotencyKey')
    const rec: AttemptRecord = {
      id: ++this.seq,
      idempotencyKey: a.idempotencyKey,
      kind: a.kind,
      provider: a.provider,
      terminalId: a.terminalId ?? null,
      registerId: a.registerId,
      orderRef: a.orderRef,
      amountCents: a.amountCents,
      surchargeCents: a.surchargeCents ?? 0,
      expectedCardType: a.expectedCardType ?? null,
      state: 'PENDING',
      requestRef: null,
      providerTxnId: null,
      parentAttemptId: a.parentAttemptId ?? null,
      refundedCents: 0,
      cardPresent: a.cardPresent ?? false,
      cancelRequested: false,
      cardBrand: null,
      cardLast4: null,
      cardKind: null,
      entryMethod: null,
      authCode: null,
      emvAid: null,
      emvAppLabel: null,
      emvJson: null,
      failureReason: null,
      manualResolutionNote: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    }
    this.rows.set(rec.id, rec)
    return { ...rec }
  }
  async update(id: number, patch: AttemptPatch, now: Date): Promise<AttemptRecord> {
    const r = this.rows.get(id)
    if (!r) throw new Error('no such attempt')
    Object.assign(r, patch, { updatedAt: now })
    return { ...r }
  }
  async addEvent(e: AttemptEvent): Promise<void> {
    this.evs.push(e)
  }
  async listByStates(registerId: string, states: TxnState[]): Promise<AttemptRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.registerId === registerId && states.includes(r.state))
      .map((r) => ({ ...r }))
  }
  async listChildren(parentId: number): Promise<AttemptRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.parentAttemptId === parentId)
      .map((r) => ({ ...r }))
  }
  async events(attemptId: number): Promise<AttemptEvent[]> {
    return this.evs.filter((e) => e.attemptId === attemptId)
  }
}

export class PrismaAttemptStore implements AttemptStore {
  constructor(private readonly db: PrismaClient) {}

  private toRec(r: any): AttemptRecord {
    return r as AttemptRecord
  }
  async findByKey(key: string): Promise<AttemptRecord | null> {
    const r = await this.db.paymentAttempt.findUnique({ where: { idempotencyKey: key } })
    return r ? this.toRec(r) : null
  }
  async get(id: number): Promise<AttemptRecord | null> {
    const r = await this.db.paymentAttempt.findUnique({ where: { id } })
    return r ? this.toRec(r) : null
  }
  async insert(a: NewAttempt, now: Date): Promise<AttemptRecord> {
    const r = await this.db.paymentAttempt.create({
      data: {
        idempotencyKey: a.idempotencyKey,
        kind: a.kind,
        provider: a.provider,
        terminalId: a.terminalId ?? null,
        registerId: a.registerId,
        orderRef: a.orderRef,
        amountCents: a.amountCents,
        surchargeCents: a.surchargeCents ?? 0,
        expectedCardType: a.expectedCardType ?? null,
        state: 'PENDING',
        parentAttemptId: a.parentAttemptId ?? null,
        cardPresent: a.cardPresent ?? false,
        createdAt: now
      }
    })
    await this.db.paymentAttemptEvent.create({
      data: { attemptId: r.id, fromState: null, toState: 'PENDING', note: 'created', at: now }
    })
    return this.toRec(r)
  }
  async update(id: number, patch: AttemptPatch): Promise<AttemptRecord> {
    const r = await this.db.paymentAttempt.update({ where: { id }, data: patch as any })
    return this.toRec(r)
  }
  async addEvent(e: AttemptEvent): Promise<void> {
    await this.db.paymentAttemptEvent.create({
      data: {
        attemptId: e.attemptId,
        fromState: e.fromState,
        toState: e.toState,
        note: e.note ?? null,
        rawJson: e.rawJson ?? null,
        at: e.at
      }
    })
  }
  async listByStates(registerId: string, states: TxnState[]): Promise<AttemptRecord[]> {
    const rows = await this.db.paymentAttempt.findMany({
      where: { registerId, state: { in: states } },
      orderBy: { id: 'asc' }
    })
    return rows.map((r) => this.toRec(r))
  }
  async listChildren(parentId: number): Promise<AttemptRecord[]> {
    const rows = await this.db.paymentAttempt.findMany({ where: { parentAttemptId: parentId } })
    return rows.map((r) => this.toRec(r))
  }
  async events(attemptId: number): Promise<AttemptEvent[]> {
    const rows = await this.db.paymentAttemptEvent.findMany({
      where: { attemptId },
      orderBy: { id: 'asc' }
    })
    return rows.map((r) => ({
      attemptId: r.attemptId,
      fromState: r.fromState as TxnState | null,
      toState: r.toState as TxnState,
      note: r.note ?? undefined,
      rawJson: r.rawJson ?? undefined,
      at: r.at
    }))
  }
}
