/**
 * @fileoverview The admin module's options and tokens, and the check run when the module is wired.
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
  MAX_CONFIGURABLE_PAYLOAD_BYTES,
  MAX_PAYLOAD_BYTES,
  MAX_SNAPSHOT_INTERVAL_MS,
  MAX_SNAPSHOT_KEY_LENGTH,
  MIN_SNAPSHOT_INTERVAL_MS
} from './admin.constants'
import type { AdminSnapshotOptions, AdminTestEmitOptions, RedisLike } from './admin.interface'

/** The token the resolved admin options are provided under. */
export const REALTIME_ADMIN_OPTIONS_TOKEN = Symbol('REALTIME_ADMIN_OPTIONS')

/**
 * The token the application provides its audit sink under. A test emit is refused while nothing
 * is provided, so the module that provides it is global or listed in the module's `imports`.
 */
export const REALTIME_ADMIN_AUDIT = Symbol('REALTIME_ADMIN_AUDIT')

/** The options after they were checked, with every default filled in. */
export interface ResolvedAdminOptions {
  readonly snapshots: Required<AdminSnapshotOptions> | undefined
  readonly testEmit: Required<AdminTestEmitOptions>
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

/** The test emit options, checked. */
function testEmitFrom(raw: unknown): Required<AdminTestEmitOptions> {
  if (typeof raw !== 'object' || raw === null) throw refused('`testEmit` must be an object')
  const isBroadcastAllowed = readHostKey(raw, 'isBroadcastAllowed') ?? false
  if (typeof isBroadcastAllowed !== 'boolean') {
    throw refused('`testEmit.isBroadcastAllowed` must be a boolean')
  }
  const maxPayloadBytes = readHostKey(raw, 'maxPayloadBytes') ?? MAX_PAYLOAD_BYTES
  if (
    typeof maxPayloadBytes !== 'number' ||
    !Number.isInteger(maxPayloadBytes) ||
    maxPayloadBytes < 1 ||
    maxPayloadBytes > MAX_CONFIGURABLE_PAYLOAD_BYTES
  ) {
    throw refused(
      `\`testEmit.maxPayloadBytes\` must be an integer from 1 to ${MAX_CONFIGURABLE_PAYLOAD_BYTES}`
    )
  }
  return { isBroadcastAllowed, maxPayloadBytes }
}

/**
 * Check the options the module was given and fill in the defaults.
 *
 * @param raw - What `forRoot` was given, or what the factory of `forRootAsync` answered.
 * @throws Error carrying `REALTIME_INVALID_OPTIONS`.
 */
export function resolveAdminOptions(raw: unknown): ResolvedAdminOptions {
  const given = raw === undefined ? {} : raw
  if (typeof given !== 'object' || given === null) throw refused('the options must be an object')
  const snapshots = readHostKey(given, 'snapshots')
  const testEmit = readHostKey(given, 'testEmit')
  return {
    snapshots: snapshots === undefined ? undefined : snapshotsFrom(snapshots),
    testEmit: testEmitFrom(testEmit === undefined ? {} : testEmit)
  }
}
