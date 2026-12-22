/** Stands in for @prisma/client in the demo build. */
import { PrismaClientKnownRequestError } from '../db/memoryClient'
export const Prisma = { PrismaClientKnownRequestError }
export class PrismaClient {
  constructor() {
    throw new Error('The demo uses the in-memory client.')
  }
}
