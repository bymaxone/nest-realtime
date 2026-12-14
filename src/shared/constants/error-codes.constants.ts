/**
 * @fileoverview Canonical error codes emitted by the library (the §14 catalog).
 * @layer shared
 */

/**
 * Canonical error codes emitted by the library. Map 1-to-1 with
 * `docs/technical_specification.md` §14.
 *
 * `TOO_MANY_CONNECTIONS` signals FIFO eviction: when a user exceeds
 * `maxConnectionsPerUser`, the OLDEST connection is evicted (closed with this
 * code) and the new one is admitted — it is never an HTTP 429 rejection.
 * `SLOW_CONSUMER` is the reason an SSE connection is closed when the client does not read
 * what is sent to it.
 */
export const REALTIME_ERROR_CODES = {
  INVALID_OPTIONS: 'REALTIME_INVALID_OPTIONS',
  NO_AUTHENTICATOR: 'REALTIME_NO_AUTHENTICATOR',
  AUTH_FAILED: 'REALTIME_AUTH_FAILED',
  REAUTHENTICATION_FAILED: 'REALTIME_REAUTHENTICATION_FAILED',
  TOO_MANY_CONNECTIONS: 'REALTIME_TOO_MANY_CONNECTIONS',
  SLOW_CONSUMER: 'REALTIME_SLOW_CONSUMER',
  INVALID_TICKET: 'REALTIME_INVALID_TICKET',
  PUBSUB_UNAVAILABLE: 'REALTIME_PUBSUB_UNAVAILABLE',
  TRANSPORT_UNAVAILABLE: 'REALTIME_TRANSPORT_UNAVAILABLE',
  REDIS_ADAPTER_FAILED: 'REALTIME_REDIS_ADAPTER_FAILED',
  PAYLOAD_TOO_LARGE: 'REALTIME_PAYLOAD_TOO_LARGE',
  REPLAY_BUFFER_MISS: 'REALTIME_REPLAY_BUFFER_MISS',
  ADMIN_INVALID_REQUEST: 'REALTIME_ADMIN_INVALID_REQUEST',
  ADMIN_LIMIT_EXCEEDED: 'REALTIME_ADMIN_LIMIT_EXCEEDED',
  ADMIN_TARGET_OUT_OF_SCOPE: 'REALTIME_ADMIN_TARGET_OUT_OF_SCOPE',
  ADMIN_STORE_UNAVAILABLE: 'REALTIME_ADMIN_STORE_UNAVAILABLE'
} as const

/** Union of canonical error code values. */
export type RealtimeErrorCode = (typeof REALTIME_ERROR_CODES)[keyof typeof REALTIME_ERROR_CODES]
