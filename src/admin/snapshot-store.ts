/**
 * @fileoverview The Redis hash instances report to: one field for each, read and judged by any of them.
 * @layer infrastructure
 *
 * Every call to the application's client is bounded, and what comes back is data another process
 * wrote: it is parsed and checked part by part before a figure of it is added to anything.
 */
import { awaitable, callHostMethod, runHook } from '@bymax-one/nest-realtime/internal'
import {
  MAX_SNAPSHOT_FIELDS,
  MAX_SNAPSHOT_FIELD_LENGTH,
  SNAPSHOT_RENAME_INTERVALS,
  STALE_SNAPSHOT_INTERVALS
} from './admin.constants'
import type { AdminSnapshotOptions, ClusterInstance, ConnectionTotals } from './admin.interface'

/** One instance's figures as they are stored. */
export type StoredSnapshot = Omit<ClusterInstance, 'isSelf'>

/** What a read of the hash found. */
export interface SnapshotRead {
  /** The snapshots that are fresh and well formed. */
  readonly live: readonly StoredSnapshot[]
  /** Fields left out of `live`. */
  readonly skipped: number
}

/** A count: a whole number, zero or more. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The value `source` holds itself under `key`. */
function own(source: unknown, key: string): unknown {
  if (typeof source !== 'object' || source === null || !Object.hasOwn(source, key)) return undefined
  return (source as Record<string, unknown>)[key]
}

/** The connection totals of a stored snapshot, or `undefined` when they are not three counts. */
function totalsOf(value: unknown): ConnectionTotals | undefined {
  const total = own(value, 'total')
  const sse = own(value, 'sse')
  const websocket = own(value, 'websocket')
  if (!isCount(total) || !isCount(sse) || !isCount(websocket)) return undefined
  return { total, sse, websocket }
}

/**
 * The field an instance writes under: its id, and from the first rename its id and a generation.
 */
function fieldName(instanceId: string, generation: number): string {
  return generation === 0 ? instanceId : `${instanceId}#${generation}`
}

/** Whether a field is one the instance of that id writes under. */
function isFieldOf(field: string, instanceId: unknown): instanceId is string {
  if (typeof instanceId !== 'string') return false
  if (field === instanceId) return true
  const rest = field.slice(instanceId.length)
  return field.startsWith(instanceId) && /^#[1-9]\d*$/.test(rest)
}

/**
 * The snapshot a field holds, or `undefined` when it is not one written under that field or is dated
 * after `latest`: a date that far ahead would win over the true one and never go stale.
 */
function parseSnapshot(field: string, text: unknown, latest: number): StoredSnapshot | undefined {
  if (field.length > MAX_SNAPSHOT_FIELD_LENGTH || typeof text !== 'string') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // What does not parse has no properties, so the checks below leave it out.
  }
  const connections = totalsOf(own(parsed, 'connections'))
  const users = own(parsed, 'users')
  const rooms = own(parsed, 'rooms')
  const at = own(parsed, 'at')
  const instanceId = own(parsed, 'instanceId')
  if (!isFieldOf(field, instanceId) || connections === undefined) return undefined
  if (!isCount(users) || !isCount(rooms) || !isCount(at) || at > latest) return undefined
  return { instanceId, connections, users, rooms, at }
}

/** The fields of a reply sorted into what is counted, what is left out and what is removed. */
function judge(
  reply: object,
  oldest: number,
  latest: number
): SnapshotRead & { readonly stale: string[] } {
  const entries: [string, unknown][] = Object.entries(reply)
  const newest = new Map<string, StoredSnapshot>()
  const stale: string[] = []
  let skipped = Math.max(0, entries.length - MAX_SNAPSHOT_FIELDS)
  for (const [field, text] of entries.slice(0, MAX_SNAPSHOT_FIELDS)) {
    const snapshot = parseSnapshot(field, text, latest)
    if (snapshot === undefined || snapshot.at < oldest) {
      skipped += 1
      if (snapshot !== undefined) stale.push(field)
      continue
    }
    const known = newest.get(snapshot.instanceId)
    if (known === undefined || known.at < snapshot.at) newest.set(snapshot.instanceId, snapshot)
  }
  return { live: [...newest.values()], skipped, stale }
}

/** The snapshot hash of one cluster. */
export class SnapshotStore {
  /** How many times this instance has changed the name it writes under. */
  private generation = 0
  /** When the field in use was last known to be written, or first tried. */
  private writtenAt: number | undefined

  constructor(
    private readonly options: Required<AdminSnapshotOptions>,
    private readonly timeoutMs: number
  ) {}

  /**
   * Writes this instance's field.
   *
   * A reader removes a field it has judged stale by name, after reading it, so a write landing in
   * between would be removed with it. An instance silent long enough to be judged stale therefore
   * writes under a new name, and removes the old one itself.
   * This holds while the difference between two clocks and the time a write takes to land stay, in
   * sum, under one interval.
   */
  async write(snapshot: StoredSnapshot): Promise<void> {
    const since = (this.writtenAt ??= snapshot.at)
    const isRenamed = snapshot.at - since >= this.options.intervalMs * SNAPSHOT_RENAME_INTERVALS
    const generation = isRenamed ? this.generation + 1 : this.generation
    const field = fieldName(snapshot.instanceId, generation)
    await this.call('hset', [this.options.key, field, JSON.stringify(snapshot)])
    this.writtenAt = snapshot.at
    this.generation = generation
    if (isRenamed) await this.remove([fieldName(snapshot.instanceId, generation - 1)])
  }

  /** Removes the field this instance writes under. */
  async removeOwn(instanceId: string): Promise<void> {
    await this.remove([fieldName(instanceId, this.generation)])
  }

  /** Removes fields. */
  private async remove(fields: readonly string[]): Promise<void> {
    await this.call('hdel', [this.options.key, ...fields])
  }

  /**
   * Reads the fields, up to the ceiling. One older than three intervals belongs to an instance that stopped reporting:
   * it is left out and removed. One that cannot be understood is left out and left where it is, since
   * it may not be this library's to delete.
   *
   * A field is judged stale by the age it had when the read was asked for, and future-dated by the
   * clock once the reply is in: an instance may have written while the reply was on its way.
   *
   * @param now - The reader's clock when asking, in epoch milliseconds.
   * @throws Whatever the client threw, or an error when it did not answer in time.
   */
  async read(now: number): Promise<SnapshotRead> {
    const asked = Date.now()
    const reply = await this.call('hgetall', [this.options.key])
    const waited = Date.now() - asked
    if (typeof reply !== 'object' || reply === null) {
      throw new TypeError('the snapshot store did not answer with a hash')
    }
    const oldest = now - this.options.intervalMs * STALE_SNAPSHOT_INTERVALS
    const latest = now + waited + this.options.intervalMs
    const { live, skipped, stale } = judge(reply, oldest, latest)
    // Housekeeping: the figures above already leave these out, so a failure to remove them changes
    // nothing that is answered, and the next read tries again.
    if (stale.length > 0) await runHook(() => this.remove(stale))
    return { live, skipped }
  }

  /** One call to the client, given up on after the timeout. */
  private async call(method: keyof AdminSnapshotOptions['client'], args: readonly unknown[]) {
    let reply: unknown
    const failure = await runHook(async () => {
      reply = await awaitable(callHostMethod<unknown>(this.options.client, method, args))
    }, this.timeoutMs)
    if (failure !== undefined) throw failure.error
    return reply
  }
}
