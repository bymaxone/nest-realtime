/**
 * @fileoverview The Redis hash instances report to: one field for each, read and judged by any of them.
 * @layer infrastructure
 *
 * Every call to the application's client is bounded, and what comes back is data another process
 * wrote: it is parsed and checked part by part before a figure of it is added to anything.
 */
import { awaitable, callHostMethod, runHook } from '@bymax-one/nest-realtime/internal'
import { STALE_SNAPSHOT_INTERVALS } from './admin.constants'
import type { AdminSnapshotOptions, ClusterInstance, ConnectionTotals } from './admin.interface'

/** One instance's figures as they are stored. */
export type StoredSnapshot = Omit<ClusterInstance, 'isSelf'>

/** What a read of the hash found. */
export interface SnapshotRead {
  /** The snapshots that are fresh and well formed. */
  readonly live: readonly StoredSnapshot[]
  /** `false` when a field was stale or could not be understood. */
  readonly isComplete: boolean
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

/** The snapshot a field holds, or `undefined` when it is not one written under that field. */
function parseSnapshot(field: string, text: unknown): StoredSnapshot | undefined {
  if (typeof text !== 'string') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  const connections = totalsOf(own(parsed, 'connections'))
  const users = own(parsed, 'users')
  const rooms = own(parsed, 'rooms')
  const at = own(parsed, 'at')
  if (own(parsed, 'instanceId') !== field || connections === undefined) return undefined
  if (!isCount(users) || !isCount(rooms) || !isCount(at)) return undefined
  return { instanceId: field, connections, users, rooms, at }
}

/** The snapshot hash of one cluster. */
export class SnapshotStore {
  constructor(
    private readonly options: Required<AdminSnapshotOptions>,
    private readonly timeoutMs: number
  ) {}

  /** Writes this instance's field. */
  async write(snapshot: StoredSnapshot): Promise<void> {
    await this.call('hset', [this.options.key, snapshot.instanceId, JSON.stringify(snapshot)])
  }

  /** Removes fields. */
  async remove(fields: readonly string[]): Promise<void> {
    await this.call('hdel', [this.options.key, ...fields])
  }

  /**
   * Reads every field. One older than three intervals belongs to an instance that stopped reporting:
   * it is left out and removed. One that cannot be understood is left out and left where it is, since
   * it may not be this library's to delete.
   *
   * @param now - The reader's clock, in epoch milliseconds.
   * @throws Whatever the client threw, or an error when it did not answer in time.
   */
  async read(now: number): Promise<SnapshotRead> {
    const reply = await this.call('hgetall', [this.options.key])
    if (typeof reply !== 'object' || reply === null) {
      throw new TypeError('the snapshot store did not answer with a hash')
    }
    const oldest = now - this.options.intervalMs * STALE_SNAPSHOT_INTERVALS
    const live: StoredSnapshot[] = []
    const stale: string[] = []
    let isComplete = true
    for (const [field, text] of Object.entries(reply)) {
      const snapshot = parseSnapshot(field, text)
      if (snapshot !== undefined && snapshot.at >= oldest) {
        live.push(snapshot)
        continue
      }
      isComplete = false
      if (snapshot !== undefined) stale.push(field)
    }
    // Housekeeping: the figures above already leave these out, so a failure to remove them changes
    // nothing that is answered, and the next read tries again.
    if (stale.length > 0) await runHook(() => this.remove(stale))
    return { live, isComplete }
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
