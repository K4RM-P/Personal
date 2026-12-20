import type { PrismaClient, Prisma } from '@prisma/client'

export type Db = PrismaClient | Prisma.TransactionClient

/** Who did something. userId null = the system (scheduled job). */
export interface Actor {
  userId: number | null
  name: string
}
export const SYSTEM_ACTOR: Actor = { userId: null, name: 'SYSTEM (auto)' }

export class OrderingError extends Error {}
/** Thrown by anything that would need a supplier format/protocol we do not have a spec for. */
export class NeedsSpecError extends OrderingError {
  constructor(what: string) {
    super(`Needs spec from supplier: ${what}. No file format or protocol is guessed.`)
  }
}
