/**
 * @fileoverview The ceilings and defaults of the admin subpath.
 * @layer contracts
 */

/** Items in a page when `limit` is not given. */
export const DEFAULT_PAGE_LIMIT = 50

/** The most items one page holds; a larger `limit` is refused, never clamped. */
export const MAX_PAGE_LIMIT = 200

/** The most bytes a test event's serialized payload may take when `maxPayloadBytes` is not set. */
export const MAX_PAYLOAD_BYTES = 16_384

/** The highest `testEmit.maxPayloadBytes` accepted. */
export const MAX_CONFIGURABLE_PAYLOAD_BYTES = 1_048_576

/** The most characters an audit actor's `id` or `plane` may have. */
export const MAX_ACTOR_ID_LENGTH = 200

/** The most characters a test event's name may have. */
export const MAX_EVENT_NAME_LENGTH = 128

/** The most characters a `tenantId` or `userId` may have. */
export const MAX_ID_LENGTH = 256

/** The most characters a room `prefix` filter may have. */
export const MAX_PREFIX_LENGTH = 64

/** The most characters of a `User-Agent` a connection view carries. */
export const MAX_USER_AGENT_LENGTH = 200

/** The most characters a cursor may have; a longer one was not issued here and is not decoded. */
export const MAX_CURSOR_LENGTH = 4_096

/** How often an instance writes its snapshot when `snapshots.intervalMs` is not set. */
export const DEFAULT_SNAPSHOT_INTERVAL_MS = 10_000

/** The shortest `snapshots.intervalMs` accepted. */
export const MIN_SNAPSHOT_INTERVAL_MS = 1_000

/** The longest `snapshots.intervalMs` accepted. */
export const MAX_SNAPSHOT_INTERVAL_MS = 300_000

/** How many intervals a snapshot may age before its instance counts as gone. */
export const STALE_SNAPSHOT_INTERVALS = 3

/** Intervals of silence after which an instance writes under a new field name. */
export const SNAPSHOT_RENAME_INTERVALS = STALE_SNAPSHOT_INTERVALS - 1

/** The most fields of the snapshot hash one read looks at. */
export const MAX_SNAPSHOT_FIELDS = 1_000

/** The most characters a field of the snapshot hash may have to be read. */
export const MAX_SNAPSHOT_FIELD_LENGTH = 64

/** The most characters a snapshot hash key may have. */
export const MAX_SNAPSHOT_KEY_LENGTH = 512
