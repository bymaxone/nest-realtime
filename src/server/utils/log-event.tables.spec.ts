/**
 * @fileoverview Pins the two `as const` tables of the log writer by exact value.
 * @layer utils
 */
import { REALTIME_LOG_EVENTS, RESERVED_KEYS } from './log-event'

// Stryker does not mutate an array literal under `as const`, so no mutant guards these tables.
describe('the log writer value tables', () => {
  // Scenario: an event code added, dropped, renamed or reordered. Expected: this comparison fails.
  // Why: a host alerts on these codes and the README lists each; the table is the contract.
  it('REALTIME_LOG_EVENTS holds exactly the catalogued event codes', () => {
    expect(REALTIME_LOG_EVENTS).toStrictEqual([
      'REALTIME_REAUTH_CACHE_WEAKENS_POLICY',
      'REALTIME_HANDSHAKE_FAILED',
      'REALTIME_HOOK_FAILED',
      'REALTIME_DELIVERY_FAILED',
      'REALTIME_SLOW_CONSUMER',
      'REALTIME_DISCONNECT_FAILED',
      'REALTIME_RECONNECTS_GIVEN_UP',
      'REALTIME_OFFLINE_QUEUE_LIMIT',
      'REALTIME_ADMIN_SNAPSHOT_FAILED',
      'REALTIME_ADMIN_AUDIT_WRITE_FAILED',
      'REALTIME_OFFLINE_QUEUE_ACK_FAILED',
      'REALTIME_PUBSUB_NOT_PROVIDED',
      'REALTIME_PUBSUB_UNSUBSCRIBE_FAILED',
      'REALTIME_PUBSUB_DROPPED',
      'REALTIME_PUBSUB_UNAVAILABLE',
      'REALTIME_CONNECTIONS_REFUSED',
      'REALTIME_HANDSHAKES_REFUSED',
      'REALTIME_REAUTH_FAILED',
      'REALTIME_REVOCATION_FAILED',
      'REALTIME_ADAPTER_MISSING',
      'REALTIME_ADAPTER_COMMAND_FAILED',
      'REALTIME_ADAPTER_PUBLISH_FAILED',
      'REALTIME_GATEWAY_OUTSIDE_NAMESPACE',
      'REALTIME_COMPOSITE_PARTIAL_FAILURE',
      'REALTIME_SERVER_NOT_ATTACHED'
    ])
  })

  // Scenario: a key a logger owns added to or dropped from the reserved list. Expected: this comparison fails.
  // Why: a field with a reserved name would overwrite the logger's own value on every line.
  it('RESERVED_KEYS holds exactly the keys a logger reads or writes as its own', () => {
    expect(RESERVED_KEYS).toStrictEqual([
      'err',
      'msg',
      'level',
      'time',
      'pid',
      'hostname',
      'name',
      'v',
      'req',
      'res',
      'service',
      'version'
    ])
  })
})
