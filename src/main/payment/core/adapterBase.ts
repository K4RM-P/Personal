/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { TransportError, type HttpClient, type HttpRequest, type HttpResponse } from './http'
import { AmbiguousOutcomeError, RequestRejectedError } from './types'

/**
 * Wraps an HttpClient call so every adapter maps transport failures the same way:
 *  - could-not-connect  -> RequestRejectedError (retryable, nothing was sent)
 *  - timeout / reset    -> AmbiguousOutcomeError (outcome unknown; engine must query)
 * Read-only calls (GET) never create a charge, so for them any transport failure is just "retryable".
 */
export async function send(
  http: HttpClient,
  req: HttpRequest,
  opts: { mutating: boolean }
): Promise<HttpResponse> {
  try {
    return await http(req)
  } catch (e) {
    if (e instanceof TransportError) {
      if (e.kind === 'connect' || !opts.mutating)
        throw new RequestRejectedError(`Network problem: ${e.message}`, 'network', true)
      throw new AmbiguousOutcomeError(`No response from provider (${e.kind}): ${e.message}`)
    }
    throw e
  }
}

/** Short random id: 32 chars [a-z0-9]. Fits every provider's idempotency/reference field limit we found. */
export function isValidIdempotencyKey(k: string): boolean {
  return /^[A-Za-z0-9_-]{25,36}$/.test(k)
}
