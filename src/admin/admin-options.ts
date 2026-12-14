/**
 * @fileoverview The admin module's options: their token, and the check run when the module is wired.
 * @layer composition
 */
import {
  REALTIME_ERROR_CODES,
  hostMethod,
  readHostKey,
  realtimeError
} from '@bymax-one/nest-realtime/internal'
import {
  DEFAULT_SNAPSHOT_INTERVAL_MS,
  MAX_SNAPSHOT_INTERVAL_MS,
  MAX_SNAPSHOT_KEY_LENGTH,
  MIN_SNAPSHOT_INTERVAL_MS
} from './admin.constants'
import type { AdminSnapshotOptions, RedisLike } from './admin.interface'

/** The token the resolved admin options are provided under. */
export const REALTIME_ADMIN_OPTIONS_TOKEN = Symbol('REALTIME_ADMIN_OPTIONS')

/** The options after they were checked, with every default filled in. */
export interface ResolvedAdminOptions {
  readonly snapshots: Required<AdminSnapshotOptions> | undefined
}

/** The boot refusal of an option. */
function refused(what: string): Error {
  return realtimeError(REALTIME_ERROR_CODES.INVALID_OPTIONS, what, {
    who: 'BymaxRealtimeAdminModule'
  })
}

/** The snapshot options, checked. */
function snapshotsFrom(raw: unknown): Required<AdminSnapshotOptions> {
  if (typeof raw !== 'object' || raw === null) throw refused('`snapshots` must be an object')
  const client = readHostKey(raw, 'client')
  if (
    typeof client !== 'object' ||
    client === null ||
    ['hset', 'hgetall', 'hdel'].some((name) => hostMethod(client, name) === undefined)
  ) {
    throw refused('`snapshots.client` must have `hset`, `hgetall` and `hdel`')
  }
  const key = readHostKey(raw, 'key')
  if (typeof key !== 'string' || key.trim() === '' || key.length > MAX_SNAPSHOT_KEY_LENGTH) {
    throw refused(
      `\`snapshots.key\` must be a non-blank string of at most ${MAX_SNAPSHOT_KEY_LENGTH} characters`
    )
  }
  const intervalMs = readHostKey(raw, 'intervalMs') ?? DEFAULT_SNAPSHOT_INTERVAL_MS
  if (
    typeof intervalMs !== 'number' ||
    !Number.isInteger(intervalMs) ||
    intervalMs < MIN_SNAPSHOT_INTERVAL_MS ||
    intervalMs > MAX_SNAPSHOT_INTERVAL_MS
  ) {
    throw refused(
      `\`snapshots.intervalMs\` must be an integer from ${MIN_SNAPSHOT_INTERVAL_MS} to ${MAX_SNAPSHOT_INTERVAL_MS}`
    )
  }
  return { client: client as RedisLike, key, intervalMs }
}

/**
 * Check the options the module was given and fill in the defaults.
 *
 * @param raw - What `forRoot` was given, or what the factory of `forRootAsync` answered.
 * @throws Error carrying `REALTIME_INVALID_OPTIONS`.
 */
export function resolveAdminOptions(raw: unknown): ResolvedAdminOptions {
  if (raw === undefined) return { snapshots: undefined }
  if (typeof raw !== 'object' || raw === null) throw refused('the options must be an object')
  const snapshots = readHostKey(raw, 'snapshots')
  return { snapshots: snapshots === undefined ? undefined : snapshotsFrom(snapshots) }
}
