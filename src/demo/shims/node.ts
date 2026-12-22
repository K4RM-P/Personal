/** The remaining Node built-ins that shared modules import. */
export const randomUUID = (): string => crypto.randomUUID()

/** Only used to spot the same file being imported twice, so a simple fingerprint is enough here. */
export function createHash(): { update(data: string | Uint8Array): { digest(): string } } {
  return {
    update: (data) => ({
      digest: () => {
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
        let a = 0xdeadbeef
        let b = 0x41c6ce57
        for (const byte of bytes) {
          a = Math.imul(a ^ byte, 2654435761)
          b = Math.imul(b ^ byte, 1597334677)
        }
        return `demo-${bytes.length}-${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`
      }
    })
  }
}

const unavailable = (): never => {
  throw new Error('Demo: this is available in the installed app.')
}
export const createInterface = unavailable
export const inflateRawSync = (): never => {
  throw new Error('Demo: please choose a CSV file. Excel files work in the installed app.')
}
export const hostname = (): string => 'Demo register'
