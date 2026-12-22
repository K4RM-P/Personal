/** The few Buffer methods used by the import and export code, on top of Uint8Array. */
type Encoding = 'utf8' | 'utf-8' | 'latin1' | 'base64'

const fromBinary = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)

export class DemoBuffer extends Uint8Array<ArrayBuffer> {
  static make(
    input: string | ArrayBuffer | ArrayLike<number>,
    encoding: Encoding = 'utf8'
  ): DemoBuffer {
    if (input instanceof ArrayBuffer) return new DemoBuffer(input)
    const bytes =
      typeof input !== 'string'
        ? input
        : encoding === 'base64'
          ? fromBinary(atob(input))
          : encoding === 'latin1'
            ? fromBinary(input)
            : new TextEncoder().encode(input)
    const out = new DemoBuffer(new ArrayBuffer(bytes.length))
    out.set(bytes)
    return out
  }
  static isBuffer(value: unknown): boolean {
    return value instanceof DemoBuffer
  }
  private view(): DataView {
    return new DataView(this.buffer, this.byteOffset, this.byteLength)
  }
  readUInt16LE(offset: number): number {
    return this.view().getUint16(offset, true)
  }
  readUInt32LE(offset: number): number {
    return this.view().getUint32(offset, true)
  }
  override toString(encoding: Encoding = 'utf8', start = 0, end = this.length): string {
    const bytes = this.subarray(start, end)
    if (encoding === 'utf8' || encoding === 'utf-8') return new TextDecoder().decode(bytes)
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return encoding === 'base64' ? btoa(binary) : binary
  }
}
Object.defineProperty(DemoBuffer, 'from', { value: DemoBuffer.make })
