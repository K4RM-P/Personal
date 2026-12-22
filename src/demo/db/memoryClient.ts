/* eslint-disable @typescript-eslint/no-explicit-any -- mirrors Prisma's dynamic query objects */
/**
 * An in-memory stand-in for PrismaClient, used only by the browser demo. It supports the parts of
 * the Prisma API that src/main uses, so the demo runs the app's real sale, tab, refund, report and
 * ordering code. Nothing is written anywhere: closing or refreshing the page discards it all.
 */
import type { FieldDef, ModelDef, SchemaDef } from './parseSchema'

type Row = Record<string, any>
type Args = Record<string, any>

export class PrismaClientKnownRequestError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message)
    this.name = 'PrismaClientKnownRequestError'
  }
}

const isObject = (v: unknown): v is Row =>
  typeof v === 'object' && v !== null && !(v instanceof Date) && !Array.isArray(v)
const comparable = (v: any): any =>
  v instanceof Date ? v.getTime() : typeof v === 'boolean' ? Number(v) : v
const same = (a: any, b: any): boolean => comparable(a ?? null) === comparable(b ?? null)
const lower = (v: unknown): string => String(v).toLowerCase()

/** SQLite order: nulls first ascending, last descending. */
function compare(a: any, b: any): number {
  const x = comparable(a ?? null)
  const y = comparable(b ?? null)
  if (x === y) return 0
  if (x === null) return -1
  if (y === null) return 1
  return x < y ? -1 : 1
}

let lastTick = 0
/** Rows written in the same moment get increasing times, so they still sort in the right order. */
function tick(): Date {
  const now = Date.now()
  // A large step back means the demo seed moved its clock, not that two writes collided.
  lastTick = now > lastTick || lastTick - now > 1000 ? now : lastTick + 1
  return new Date(lastTick)
}

class Table {
  readonly rows = new Map<any, Row>()
  private nextId = 1
  private readonly indexes = new Map<string, Map<any, Set<any>>>()

  constructor(readonly def: ModelDef) {
    const indexed = new Set(def.uniques.filter((u) => u.length === 1).map((u) => u[0]))
    for (const f of Object.values(def.fields))
      if (f.relation?.owner) indexed.add(f.relation.localField)
    indexed.delete(def.idField)
    for (const field of indexed) this.indexes.set(field, new Map())
  }

  takeId(): number {
    return this.nextId++
  }

  put(row: Row): void {
    const key = row[this.def.idField]
    const before = this.rows.get(key)
    if (typeof key === 'number' && key >= this.nextId) this.nextId = key + 1
    for (const [field, index] of this.indexes) {
      if (before && same(before[field], row[field])) continue
      if (before) index.get(before[field] ?? null)?.delete(key)
      const value = row[field] ?? null
      if (!index.has(value)) index.set(value, new Set())
      index.get(value)!.add(key)
    }
    this.rows.set(key, row)
  }

  remove(key: any): void {
    const row = this.rows.get(key)
    if (!row) return
    for (const [field, index] of this.indexes) index.get(row[field] ?? null)?.delete(key)
    this.rows.delete(key)
  }

  /** Rows where `field` equals `value`, through an index when there is one. */
  equal(field: string, value: any): Row[] | null {
    if (field === this.def.idField) {
      const row = this.rows.get(value)
      return row ? [row] : []
    }
    const index = this.indexes.get(field)
    if (!index) return null
    return [...(index.get(value ?? null) ?? [])].map((key) => this.rows.get(key)!)
  }
}

type Undo = Array<() => void>

/** Like Prisma's own promise: nothing runs until it is awaited or passed to $transaction. */
class LazyOperation<T> implements Promise<T> {
  readonly [Symbol.toStringTag] = 'PrismaPromise'
  private started?: Promise<T>
  constructor(readonly run: (undo?: Undo) => T) {}
  private start(): Promise<T> {
    return (this.started ??= new Promise((resolve) => resolve(this.run())))
  }
  then<A = T, B = never>(
    ok?: ((value: T) => A | PromiseLike<A>) | null,
    fail?: ((reason: any) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return this.start().then(ok, fail)
  }
  catch<B = never>(fail?: ((reason: any) => B | PromiseLike<B>) | null): Promise<T | B> {
    return this.start().catch(fail)
  }
  finally(done?: (() => void) | null): Promise<T> {
    return this.start().finally(done)
  }
}

export class MemoryDatabase {
  private readonly tables: Record<string, Table> = {}

  constructor(private readonly schema: SchemaDef) {
    for (const def of Object.values(schema)) this.tables[def.name] = new Table(def)
  }

  private table(model: string): Table {
    return this.tables[model]
  }

  // ---- filtering ---------------------------------------------------------

  private matchesValue(value: any, filter: any): boolean {
    if (!isObject(filter)) return same(value, filter)
    return Object.entries(filter).every(([op, arg]) => {
      if (arg === undefined) return true
      const isNull = value === null || value === undefined
      switch (op) {
        case 'equals':
          return same(value, arg)
        case 'not':
          if (arg === null) return !isNull
          return !isNull && !this.matchesValue(value, arg)
        case 'in':
          return !isNull && (arg as any[]).some((x) => same(value, x))
        case 'notIn':
          return !isNull && !(arg as any[]).some((x) => same(value, x))
        case 'lt':
          return !isNull && comparable(value) < comparable(arg)
        case 'lte':
          return !isNull && comparable(value) <= comparable(arg)
        case 'gt':
          return !isNull && comparable(value) > comparable(arg)
        case 'gte':
          return !isNull && comparable(value) >= comparable(arg)
        case 'contains':
          return !isNull && lower(value).includes(lower(arg))
        case 'startsWith':
          return !isNull && lower(value).startsWith(lower(arg))
        case 'endsWith':
          return !isNull && lower(value).endsWith(lower(arg))
        default:
          throw new Error(`The demo database does not support the "${op}" filter.`)
      }
    })
  }

  private related(row: Row, field: FieldDef): Row[] {
    const { model, localField, foreignField } = field.relation!
    const key = row[localField]
    if (key === null || key === undefined) return []
    const table = this.table(model)
    return table.equal(foreignField, key) ?? this.scan(table, foreignField, key)
  }

  private scan(table: Table, field: string, value: any): Row[] {
    return [...table.rows.values()].filter((r) => same(r[field], value))
  }

  private matches(def: ModelDef, row: Row, where?: Args): boolean {
    if (!where) return true
    return Object.entries(where).every(([key, filter]) => {
      if (filter === undefined) return true
      const all = (Array.isArray(filter) ? filter : [filter]) as Args[]
      if (key === 'AND') return all.every((w) => this.matches(def, row, w))
      if (key === 'OR') return all.some((w) => this.matches(def, row, w))
      if (key === 'NOT') return all.every((w) => !this.matches(def, row, w))
      const field = def.fields[key]
      if (!field) {
        // Compound unique key: { supplierId_productId: { supplierId, productId } }
        if (def.uniques.some((u) => u.length > 1 && u.join('_') === key))
          return this.matches(def, row, filter as Args)
        throw new Error(`Unknown field ${def.name}.${key}`)
      }
      if (!field.relation) return this.matchesValue(row[key], filter)
      const other = this.schema[field.relation.model]
      const rows = this.related(row, field)
      if (field.list) {
        const { some, none, every } = filter as Args
        return (
          (some === undefined || rows.some((r) => this.matches(other, r, some))) &&
          (none === undefined || !rows.some((r) => this.matches(other, r, none))) &&
          (every === undefined || rows.every((r) => this.matches(other, r, every)))
        )
      }
      if (filter === null) return rows.length === 0
      const f = filter as Args
      if ('is' in f)
        return f.is === null ? !rows[0] : !!rows[0] && this.matches(other, rows[0], f.is)
      if ('isNot' in f)
        return f.isNot === null ? !!rows[0] : !rows[0] || !this.matches(other, rows[0], f.isNot)
      return !!rows[0] && this.matches(other, rows[0], f)
    })
  }

  private filter(def: ModelDef, where?: Args): Row[] {
    const table = this.table(def.name)
    let candidates: Row[] | null = null
    for (const [key, value] of Object.entries(where ?? {})) {
      const field = def.fields[key]
      if (!field || field.relation || value === undefined || value === null) continue
      if (!isObject(value)) candidates = table.equal(key, value)
      else if (Array.isArray(value.in) && key === def.idField)
        candidates = [...new Set(value.in)].flatMap((id) => table.equal(key, id)!)
      if (candidates) break
    }
    return (candidates ?? [...table.rows.values()]).filter((r) => this.matches(def, r, where))
  }

  // ---- ordering, shaping -------------------------------------------------

  private orderValue(def: ModelDef, row: Row, order: Args): { value: any; dir: string } {
    const [key, spec] = Object.entries(order)[0]
    if (typeof spec === 'string') return { value: row[key], dir: spec }
    const field = def.fields[key]
    if (!field.relation) return { value: row[key], dir: spec.sort }
    const rows = this.related(row, field)
    if ('_count' in spec) return { value: rows.length, dir: spec._count }
    const other = this.schema[field.relation.model]
    return rows[0]
      ? this.orderValue(other, rows[0], spec)
      : { value: null, dir: Object.values(spec)[0] as string }
  }

  private sort(def: ModelDef, rows: Row[], orderBy?: Args | Args[]): Row[] {
    const orders = (Array.isArray(orderBy) ? orderBy : [orderBy])
      .flatMap((o) => Object.entries(o ?? {}).map(([k, v]) => ({ [k]: v })))
      .filter((o) => Object.values(o)[0] !== undefined)
    if (orders.length === 0) return rows
    return rows
      .map((row) => ({ row, keys: orders.map((o) => this.orderValue(def, row, o)) }))
      .sort((a, b) => {
        for (let i = 0; i < orders.length; i++) {
          const c = compare(a.keys[i].value, b.keys[i].value)
          if (c !== 0) return a.keys[i].dir === 'desc' ? -c : c
        }
        return 0
      })
      .map((x) => x.row)
  }

  private shape(def: ModelDef, row: Row, args: Args = {}): Row {
    const picked = args.select ?? args.include
    const out: Row = {}
    for (const field of Object.values(def.fields)) {
      if (!field.relation && (!args.select || args.select[field.name]))
        out[field.name] = row[field.name] ?? null
    }
    for (const [key, spec] of Object.entries(picked ?? {})) {
      if (!spec) continue
      if (key === '_count') {
        const wanted = (spec as Args).select as Args
        out._count = Object.fromEntries(
          Object.entries(wanted)
            .filter(([, v]) => v)
            .map(([name, v]) => {
              const field = def.fields[name]
              const other = this.schema[field.relation!.model]
              const where = isObject(v) ? v.where : undefined
              return [
                name,
                this.related(row, field).filter((r) => this.matches(other, r, where)).length
              ]
            })
        )
        continue
      }
      const field = def.fields[key]
      if (!field?.relation) continue
      const nested = (isObject(spec) ? spec : {}) as Args
      const other = this.schema[field.relation.model]
      const rows = this.related(row, field)
      out[key] = field.list
        ? this.page(other, rows, nested).map((r) => this.shape(other, r, nested))
        : rows[0]
          ? this.shape(other, rows[0], nested)
          : null
    }
    return out
  }

  private page(def: ModelDef, rows: Row[], args: Args): Row[] {
    let out = this.sort(
      def,
      args.where ? rows.filter((r) => this.matches(def, r, args.where)) : rows,
      args.orderBy
    )
    if (args.distinct) {
      const fields = [args.distinct].flat() as string[]
      const seen = new Set<string>()
      out = out.filter((r) => {
        const key = JSON.stringify(fields.map((f) => comparable(r[f] ?? null)))
        return seen.has(key) ? false : !!seen.add(key)
      })
    }
    if (args.cursor) {
      const start = out.findIndex((r) => this.matches(def, r, args.cursor))
      out = start < 0 ? [] : out.slice(start)
    }
    const skip = args.skip ?? 0
    return out.slice(skip, args.take === undefined ? undefined : skip + args.take)
  }

  private summarize(rows: Row[], args: Args): Row {
    const out: Row = {}
    if (args._count === true) out._count = rows.length
    else if (args._count)
      out._count = Object.fromEntries(
        Object.keys(args._count).map((k) => [
          k,
          k === '_all' ? rows.length : rows.filter((r) => (r[k] ?? null) !== null).length
        ])
      )
    for (const op of ['_sum', '_avg', '_min', '_max'] as const) {
      if (!args[op]) continue
      out[op] = Object.fromEntries(
        Object.keys(args[op]).map((k) => {
          const values = rows.map((r) => r[k] ?? null).filter((v) => v !== null)
          if (values.length === 0) return [k, null]
          if (op === '_min') return [k, values.reduce((a, b) => (compare(a, b) <= 0 ? a : b))]
          if (op === '_max') return [k, values.reduce((a, b) => (compare(a, b) >= 0 ? a : b))]
          const sum = values.reduce((a, b) => a + b, 0)
          return [k, op === '_sum' ? sum : sum / values.length]
        })
      )
    }
    return out
  }

  private group(def: ModelDef, args: Args): Row[] {
    const by = [args.by].flat() as string[]
    const groups = new Map<string, Row[]>()
    for (const row of this.filter(def, args.where)) {
      const key = JSON.stringify(by.map((f) => comparable(row[f] ?? null)))
      const rows = groups.get(key)
      if (rows) rows.push(row)
      else groups.set(key, [row])
    }
    const orders = [args.orderBy ?? []].flat() as Args[]
    const shaped = [...groups.values()].map((rows) => ({
      row: {
        ...Object.fromEntries(by.map((f) => [f, rows[0][f] ?? null])),
        ...this.summarize(rows, args)
      },
      keys: orders.map((o) => {
        const [key, spec] = Object.entries(o)[0]
        if (!isObject(spec)) return { value: rows[0][key], dir: spec }
        const [field, dir] = Object.entries(spec)[0]
        const total = this.summarize(rows, { [key]: { [field]: true } })
        return { value: total[key][field], dir }
      })
    }))
    shaped.sort((a, b) => {
      for (let i = 0; i < orders.length; i++) {
        const c = compare(a.keys[i].value, b.keys[i].value)
        if (c !== 0) return a.keys[i].dir === 'desc' ? -c : c
      }
      return 0
    })
    const skip = args.skip ?? 0
    return shaped
      .slice(skip, args.take === undefined ? undefined : skip + args.take)
      .map((g) => g.row)
  }

  // ---- writing -----------------------------------------------------------

  private write(table: Table, row: Row, undo?: Undo): Row {
    const key = row[table.def.idField]
    const before = table.rows.get(key)
    for (const unique of table.def.uniques) {
      if (unique.some((f) => (row[f] ?? null) === null)) continue
      if (before && unique.every((f) => same(before[f], row[f]))) continue
      const rivals = table.equal(unique[0], row[unique[0]]) ?? [...table.rows.values()]
      if (rivals.some((r) => r !== before && unique.every((f) => same(r[f], row[f]))))
        throw new PrismaClientKnownRequestError(
          `Unique constraint failed on the fields: (${unique.map((u) => `\`${u}\``).join(',')})`,
          'P2002'
        )
    }
    for (const field of Object.values(table.def.fields)) {
      const rel = field.relation
      if (!rel?.owner || (row[rel.localField] ?? null) === null) continue
      if (before && same(before[rel.localField], row[rel.localField])) continue
      if (!this.table(rel.model).equal(rel.foreignField, row[rel.localField])?.length)
        throw new PrismaClientKnownRequestError(
          `Foreign key constraint violated: ${table.def.name}.${rel.localField}`,
          'P2003'
        )
    }
    table.put(row)
    undo?.push(() => (before ? table.put(before) : table.remove(key)))
    return row
  }

  private insert(def: ModelDef, data: Args, undo?: Undo): Row {
    const table = this.table(def.name)
    const row: Row = {}
    const children: Array<[FieldDef, Args]> = []
    for (const [key, value] of Object.entries(data)) {
      const field = def.fields[key]
      if (!field) throw new Error(`Unknown field ${def.name}.${key}`)
      if (!field.relation) row[key] = value
      else if (value !== undefined) {
        if (field.relation.owner)
          row[field.relation.localField] = this.linkParent(field, value, undo)
        else children.push([field, value])
      }
    }
    const now = tick()
    for (const field of Object.values(def.fields)) {
      if (field.relation || row[field.name] !== undefined) continue
      if (field.updatedAt) row[field.name] = now
      else if (field.default?.kind === 'autoincrement') row[field.name] = table.takeId()
      else if (field.default?.kind === 'now') row[field.name] = now
      else if (field.default?.kind === 'uuid') row[field.name] = crypto.randomUUID()
      else if (field.default?.kind === 'literal') row[field.name] = field.default.value
      else if (field.optional) row[field.name] = null
      else throw new Error(`Argument \`${field.name}\` is missing for ${def.name}.`)
    }
    this.write(table, row, undo)
    for (const [field, value] of children) this.writeChildren(row, field, value, undo)
    return row
  }

  private linkParent(field: FieldDef, value: Args, undo?: Undo): any {
    const parent = this.schema[field.relation!.model]
    if (value.create) return this.insert(parent, value.create, undo)[field.relation!.foreignField]
    if (value.connect) return this.one(parent, value.connect)[field.relation!.foreignField]
    if (value.disconnect) return null
    throw new Error(`Unsupported nested write on ${field.name}`)
  }

  private writeChildren(row: Row, field: FieldDef, value: Args, undo?: Undo): void {
    const { model, localField, foreignField } = field.relation!
    const child = this.schema[model]
    if (value.deleteMany)
      for (const w of [value.deleteMany].flat() as Args[])
        for (const r of this.related(row, field).filter((x) => this.matches(child, x, w)))
          this.erase(child, r, undo)
    const rows = [value.create ?? [], value.createMany?.data ?? []].flat() as Args[]
    for (const data of rows) this.insert(child, { ...data, [foreignField]: row[localField] }, undo)
  }

  private change(def: ModelDef, before: Row, data: Args, undo?: Undo): Row {
    const row = { ...before }
    const children: Array<[FieldDef, Args]> = []
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue
      const field = def.fields[key]
      if (!field) throw new Error(`Unknown field ${def.name}.${key}`)
      if (field.relation) {
        if (field.relation.owner)
          row[field.relation.localField] = this.linkParent(field, value, undo)
        else children.push([field, value])
      } else if (isObject(value)) {
        if ('set' in value) row[key] = value.set
        else if ('increment' in value) row[key] = before[key] + value.increment
        else if ('decrement' in value) row[key] = before[key] - value.decrement
        else throw new Error(`Unsupported update on ${def.name}.${key}`)
      } else row[key] = value
    }
    for (const field of Object.values(def.fields))
      if (field.updatedAt && data[field.name] === undefined) row[field.name] = tick()
    this.write(this.table(def.name), row, undo)
    for (const [field, value] of children) this.writeChildren(row, field, value, undo)
    return row
  }

  private erase(def: ModelDef, row: Row, undo?: Undo): void {
    for (const other of Object.values(this.schema)) {
      for (const field of Object.values(other.fields)) {
        const rel = field.relation
        if (!rel?.owner || rel.model !== def.name) continue
        const key = row[rel.foreignField]
        const children = this.table(other.name).equal(rel.localField, key) ?? []
        for (const child of children) {
          if (rel.onDelete === 'Cascade') this.erase(other, child, undo)
          else if (other.fields[rel.localField].optional)
            this.write(this.table(other.name), { ...child, [rel.localField]: null }, undo)
          else
            throw new PrismaClientKnownRequestError(
              `Foreign key constraint violated: ${other.name}.${rel.localField}`,
              'P2003'
            )
        }
      }
    }
    const table = this.table(def.name)
    table.remove(row[def.idField])
    undo?.push(() => table.put(row))
  }

  private one(def: ModelDef, where: Args): Row {
    const row = this.filter(def, where)[0]
    if (!row)
      throw new PrismaClientKnownRequestError(
        `An operation failed because it depends on one or more records that were required but not found. No ${def.name} record was found.`,
        'P2025'
      )
    return row
  }

  run(model: string, method: string, args: Args = {}, undo?: Undo): any {
    const def = this.schema[model]
    const first = (): Row | undefined => this.page(def, this.filter(def, args.where), args)[0]
    switch (method) {
      case 'findMany': {
        const { where, ...rest } = args
        return this.page(def, this.filter(def, where), rest).map((r) => this.shape(def, r, args))
      }
      case 'findFirst':
      case 'findUnique': {
        const row = first()
        return row ? this.shape(def, row, args) : null
      }
      case 'findFirstOrThrow':
      case 'findUniqueOrThrow':
        return this.shape(def, first() ?? this.one(def, args.where), args)
      case 'count':
        return this.page(def, this.filter(def, args.where), args).length
      case 'aggregate':
        return this.summarize(this.filter(def, args.where), args)
      case 'groupBy':
        return this.group(def, args)
      case 'create':
        return this.shape(def, this.insert(def, args.data ?? {}, undo), args)
      case 'createMany':
      case 'createManyAndReturn': {
        const rows: Row[] = []
        for (const data of [args.data].flat() as Args[]) {
          try {
            rows.push(this.insert(def, data, undo))
          } catch (err) {
            const duplicate = (err as PrismaClientKnownRequestError).code === 'P2002'
            if (!args.skipDuplicates || !duplicate) throw err
          }
        }
        return method === 'createMany'
          ? { count: rows.length }
          : rows.map((r) => this.shape(def, r, args))
      }
      case 'update':
        return this.shape(def, this.change(def, this.one(def, args.where), args.data, undo), args)
      case 'updateMany': {
        const rows = this.filter(def, args.where)
        for (const row of rows) this.change(def, row, args.data, undo)
        return { count: rows.length }
      }
      case 'upsert': {
        const row = this.filter(def, args.where)[0]
        const next = row
          ? this.change(def, row, args.update, undo)
          : this.insert(def, args.create, undo)
        return this.shape(def, next, args)
      }
      case 'delete': {
        const row = this.one(def, args.where)
        const shaped = this.shape(def, row, args)
        this.erase(def, row, undo)
        return shaped
      }
      case 'deleteMany': {
        const rows = this.filter(def, args.where)
        for (const row of rows) this.erase(def, row, undo)
        return { count: rows.length }
      }
      default:
        throw new Error(`The demo database does not support ${model}.${method}().`)
    }
  }

  // ---- the three raw statements src/main uses ----------------------------

  /** Full-text search of the catalogue: every word must start a word somewhere in the row. */
  rawQuery(sql: string, params: any[]): Row[] {
    if (!/catalog_fts MATCH/.test(sql)) return []
    const words = [...String(params[0]).matchAll(/"([^"]+)"\*/g)].map((m) => lower(m[1]))
    const hits: Row[] = []
    for (const row of this.table('CatalogProduct').rows.values()) {
      const text = lower(
        [
          row.description,
          row.displayName,
          row.genericName,
          row.din,
          row.itemNumber,
          row.dosageForm,
          row.strength,
          row.vendorCode,
          row.gtinPrimary
        ]
          .filter(Boolean)
          .join(' ')
      ).split(/[^\p{L}\p{N}]+/u)
      if (words.every((w) => text.some((t) => t.startsWith(w))))
        hits.push({ catalogProductId: row.id })
      if (hits.length >= (params[1] ?? Infinity)) break
    }
    return hits
  }

  /** "Supplier retail" pricing: catalogue items take the supplier's list price. */
  rawExecute(sql: string, undo?: Undo): number {
    if (!/UPDATE "Product" SET/.test(sql)) return 0
    const listPrice = new Map<string, number>()
    for (const row of this.filter(this.schema.CatalogProduct, { importBatch: { isActive: true } }))
      if (row.listPriceCents > 0) listPrice.set(row.itemNumber, row.listPriceCents)
    const rows = this.filter(this.schema.Product, {
      origin: 'CATALOG',
      OR: [{ isPinned: false }, { fallbackPinned: true }]
    }).filter((p) => listPrice.has(p.sourceItemNumber))
    for (const p of rows)
      this.write(
        this.table('Product'),
        {
          ...p,
          priceCents: listPrice.get(p.sourceItemNumber),
          isPinned: true,
          fallbackPinned: true
        },
        undo
      )
    return rows.length
  }
}

/** Builds an object with the shape of PrismaClient over a MemoryDatabase. */
export function createMemoryClient(schema: SchemaDef, db = new MemoryDatabase(schema)): any {
  let queue: Promise<unknown> = Promise.resolve()

  const build = (undo?: Undo): any => {
    const client: Row = {
      $connect: async () => undefined,
      $disconnect: async () => undefined,
      $queryRawUnsafe: (sql: string, ...params: any[]) =>
        new LazyOperation(() => db.rawQuery(sql, params)),
      $executeRawUnsafe: (sql: string) => new LazyOperation((u) => db.rawExecute(sql, u ?? undo))
    }
    for (const model of Object.keys(schema)) {
      client[model[0].toLowerCase() + model.slice(1)] = new Proxy(
        {},
        {
          get: (_t, method: string) => (args?: Args) =>
            new LazyOperation((u) => db.run(model, method, args, u ?? undo))
        }
      )
    }
    return client
  }

  const client = build()
  /** One transaction at a time; any error puts every changed row back. */
  client.$transaction = (work: any): Promise<unknown> => {
    const attempt = async (): Promise<unknown> => {
      const undo: Undo = []
      try {
        if (Array.isArray(work)) return work.map((op: LazyOperation<unknown>) => op.run(undo))
        return await work(build(undo))
      } catch (err) {
        for (const step of undo.reverse()) step()
        throw err
      }
    }
    const result = queue.then(attempt)
    queue = result.catch(() => undefined)
    return result
  }
  return client
}
