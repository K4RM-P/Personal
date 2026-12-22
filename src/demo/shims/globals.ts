/** Node globals the shared business code expects. Imported first by main.tsx. */
import { DemoBuffer } from './buffer'

const g = globalThis as unknown as Record<string, unknown>
g.Buffer = DemoBuffer
g.global = globalThis
g.process = { env: {}, platform: 'browser', cwd: () => '/demo', contextIsolated: true }
