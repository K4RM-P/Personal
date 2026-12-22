/** The demo never connects to a payment company or the portal. */
export async function ensureOAuthToken(): Promise<{ ok: false; code: string; message: string }> {
  return {
    ok: false,
    code: 'demo',
    message: 'Demo: connecting a payment account works in the installed app.'
  }
}
