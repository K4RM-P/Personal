import type { TerminalAdapter } from '../../main/payment/core/types'
import {
  TransportError,
  type HttpClient,
  type HttpRequest,
  type HttpResponse
} from '../../main/payment/core/http'

/**
 * What a fake provider should do for the next charge. Shared by every provider fixture so one conformance
 * suite can drive all of them.
 */
export interface Behavior {
  outcome: 'approve' | 'decline' | 'customerCancel'
  cardKind: 'CREDIT' | 'INTERAC'
  /**
   * Fault on the request that moves money:
   *  - timeoutAfterProcessing: provider processed it, the client never got the answer
   *  - dropBeforeProcessing: connection died before the provider received it
   */
  fault?: 'timeoutAfterProcessing' | 'dropBeforeProcessing'
  /** Terminal never answers by itself (customer walked away); only a cancel ends it. */
  hold?: boolean
  /** Decline the next refund. */
  refundDeclines?: boolean
}

export interface RefundCall {
  amountCents: number
  cardPresent: boolean
}

export interface Harness {
  id: string
  behavior: Behavior
  adapter: TerminalAdapter
  /** Distinct charges that actually reached processing at the provider. */
  charges(): number
  refunds(): RefundCall[]
  voids(): number
  /** Amount to use for a scenario; most fixtures ignore it, the simulator keys outcomes off the cents. */
  amountFor(kind: 'normal' | 'decline' | 'cancel' | 'interac'): number
  /** Create a fresh adapter instance wired to the SAME fake provider state (simulates an app restart). */
  restart(): TerminalAdapter
}

export const defaultBehavior = (): Behavior => ({ outcome: 'approve', cardKind: 'CREDIT' })

export function res(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): HttpResponse {
  return { status, body, headers }
}

export type Route = (req: HttpRequest) => HttpResponse | Promise<HttpResponse>

/** Builds an HttpClient from a router. Unknown routes fail the test loudly (an adapter calling something undocumented is a bug). */
export function fakeHttp(route: Route, log?: HttpRequest[]): HttpClient {
  return async (req) => {
    log?.push(req)
    return route(req)
  }
}

export function timeout(): never {
  throw new TransportError('simulated timeout', 'timeout')
}
export function drop(): never {
  throw new TransportError('simulated connection reset', 'reset')
}

export function formOf(req: HttpRequest): URLSearchParams {
  return new URLSearchParams(req.form ?? '')
}
