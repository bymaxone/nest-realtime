/**
 * @fileoverview The shared runtime both public entry points build on.
 * @layer composition
 *
 * NOT PUBLIC API. It is present in the `exports` map because it has to be
 * resolvable at runtime, not because consumers should import it — nothing here
 * is covered by the package's compatibility promise.
 *
 * It exists because entry points are separate bundles. Anything reached from
 * two of them by a relative path is *copied* into each, and a copied class or
 * `Symbol` is a different injection token: registering a module from one entry
 * and injecting its services from another then fails with
 * `UnknownElementException`. Owning the shared graph in one bundle that both
 * import by package specifier gives it a single identity, which code splitting
 * could not: the entries are built separately.
 *
 * Anything that touches `@nestjs/websockets`, `@nestjs/platform-socket.io` or
 * `socket.io` stays out: this bundle is reachable from the root, and pulling
 * them in here would put them back in an SSE-only install.
 */

// Composition — the seam each entry point supplies its wiring to.
export { composeForRoot, composeForRootAsync } from '../server/composition/realtime-module.factory'
export type {
  TransportRegistration,
  TransportWiring
} from '../server/composition/transport-wiring.interface'
export { sseWiring } from '../server/composition/sse-wiring'
export { BymaxRealtimeModule } from '../server/realtime.module'

// Injection tokens — `Symbol`s, and therefore identity-sensitive.
export {
  REALTIME_ADMIN_MARKER_TOKEN,
  REALTIME_AUTHENTICATOR_TOKEN,
  REALTIME_HOOKS_TOKEN,
  REALTIME_INSTANCE_ID_TOKEN,
  REALTIME_OFFLINE_QUEUE_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  REALTIME_PRESENCE_TOKEN,
  REALTIME_PUBSUB_TOKEN,
  REALTIME_TRANSPORT_TOKEN
} from '../server/constants/injection-tokens.constants'
export { DEFAULT_HOOK_TIMEOUT_MS } from '../server/constants/injection-tokens.constants'

// The capability contribution: the closed name list is public through the root, the contract
// types with it; the class is registered by the composition and named nowhere else.
export { BYMAX_REALTIME_CAPABILITIES } from '../server/capabilities/capability-contract'
export type {
  IRealtimeCapabilityContribution,
  IRealtimeCapabilityEntry
} from '../server/capabilities/capability-contract'

export { RealtimeCapabilitiesContributor } from '../server/capabilities/realtime-capabilities.contributor'

// Services and registries — classes used as injection tokens.
export { ConnectionRegistry } from '../server/services/connection-registry.service'
export type { ConnectionRecord } from '../server/services/connection-registry.service'
export { EventIdGenerator } from '../server/services/event-id-generator.service'
export { RealtimeService } from '../server/services/realtime.service'
export { ReauthenticationService } from '../server/services/reauthentication.service'
export {
  AuthenticationGate,
  AuthenticationUnavailableError
} from '../server/services/authentication-gate.service'
export {
  ConnectionAdmission,
  ConnectionLimitError,
  UNBOUNDED_TICKET
} from '../server/services/connection-admission.service'
export type { AdmissionTicket } from '../server/services/connection-admission.service'
export { RoomRegistry } from '../server/services/room-registry.service'
export { OfflineQueueDeliveryService } from '../server/offline-queue/offline-queue-delivery.service'

// SSE transport — shared because `'both'` composes it with WebSocket.
export { EventReplayBuffer } from '../server/transports/sse/event-replay-buffer'
export { HeartbeatService } from '../server/transports/sse/heartbeat.service'
export { SseSubscriptionHandler } from '../server/transports/sse/sse-subscription.handler'
export { SseTransport } from '../server/transports/sse/sse.transport'
export { createSseController } from '../server/factories/sse-controller.factory'

// One report for each window, shared with the WebSocket entry's adapter.
export { windowedReport } from '../server/utils/windowed-report'

// Counts the transports keep for the optional observability entry.
export {
  EVICTION_REASONS,
  REFUSAL_REASONS,
  RealtimeMetricsTally,
  TALLY_TRANSPORTS
} from '../server/observability/realtime-metrics-tally'
export { RealtimeTracing } from '../server/observability/realtime-tracing'
export type {
  RealtimeSpanAttributes,
  RealtimeSpanName
} from '../server/observability/realtime-tracing'
export type {
  EvictionReason,
  RefusalReason,
  TallyTransport
} from '../server/observability/realtime-metrics-tally'

// Pub/sub.
export { InMemoryPubSub } from '../server/pubsub/in-memory-pubsub'
export { RealtimePubSubSubscriber } from '../server/pubsub/realtime-pubsub-subscriber'
export { RedisRealtimePubSub } from '../server/pubsub/redis-realtime-pubsub'
export type { RedisRealtimePubSubOptions } from '../server/pubsub/redis-realtime-pubsub'

// Offline queue.
export { RedisOfflineQueue } from '../server/offline-queue/redis-offline-queue'
export type { RedisOfflineQueueOptions } from '../server/offline-queue/redis-offline-queue'

// Utilities and contracts.
export { assertIdentityIsNotBlank, resolveAuthTenant } from '../server/utils/assert-identity'
export { admitRooms } from '../server/utils/admit-rooms'
export {
  assertBuiltinsIntact,
  replacedBuiltinCount,
  returnable
} from '../server/utils/builtin-baseline'
// The built-ins taken when the baseline is recorded, so the WebSocket code calls the copies the check compared.
export { apply, entries, freeze, includes, isArray, keys } from '../server/utils/captured-builtins'
export { composeRoomId } from '../server/utils/compose-room-id'
export { awaitable, shielded, started } from '../server/utils/within-deadline'
export { describeError } from '../server/utils/describe-error'
export { logEvent, REALTIME_LOG_EVENTS } from '../server/utils/log-event'
export type { LogFields, RealtimeLogEvent } from '../server/utils/log-event'
export { callHostMethod, hostMethod, readHostKey } from '../server/utils/read-host-key'
export { isErrorReply, redisFailure } from '../server/pubsub/redis-failure'
export { quitWithin } from '../server/utils/quit-within'
export type { QuitableClient } from '../server/utils/quit-within'
export { runHook } from '../server/utils/run-hook'
export { unavailableError } from '../server/utils/unavailable-error'
export {
  refuseIllFormedAim,
  refuseReservedRoom,
  requireRoomName,
  requireUserId
} from '../server/utils/reserved-room'
export { isWellFormed } from '../server/utils/well-formed'
export { realtimeError } from '../server/utils/realtime-error'
export type { CodedError } from '../server/utils/realtime-error'
export { reportDeliveryFailure } from '../server/utils/report-delivery-failure'
export { parseCookieHeader } from '../server/utils/parse-cookie-header'
export * from '../server/interfaces'
export type {
  EmitAim,
  IReportingTransport
} from '../server/transports/reporting-transport.interface'
export {
  ADMISSION_ROOM_LIMITS,
  ROOM_PREFIXES,
  RESERVED_EVENT_NAMES,
  REALTIME_ERROR_CODES
} from '../shared'
export type {
  PublicConnectionMeta,
  RealtimeErrorCode,
  RealtimeEvent,
  ReservedEventName,
  RoomPrefix,
  TransportMode
} from '../shared'

export { socketNamespace } from '../server/utils/socket-namespace'
export { DEFAULT_SSE, DEFAULT_WS_MAX_CONNECTIONS_PER_USER } from '../server/config/default-options'
export {
  DEFAULT_AUTHENTICATE_TIMEOUT_MS,
  DEFAULT_MAX_PENDING_HANDSHAKES
} from '../server/services/authentication-gate.service'
export { DEFAULT_MAX_CONNECTIONS } from '../server/services/connection-admission.service'
export { resolvePolicy } from '../server/services/reauthentication.service'
export { REALTIME_METRIC_NAMES } from '../server/constants/metric-names.constants'
