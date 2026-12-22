/// <reference types="vite/client" />
declare module 'virtual:demo-schema' {
  import type { SchemaDef } from './db/parseSchema'
  const schema: SchemaDef
  export default schema
}
declare const __DEMO_VERSION__: string
