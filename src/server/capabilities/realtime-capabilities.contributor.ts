/**
 * @fileoverview The contributor that describes this package to `@bymax-one/nest-core`.
 * @layer composition
 *
 * A singleton registered by every module registration, marked with the key the core scans for. It
 * reads the resolved options and the bus the module built, performs no I/O and never throws.
 */
import { Inject, Injectable, Optional, SetMetadata } from '@nestjs/common'
import {
  REALTIME_ADMIN_MARKER_TOKEN,
  REALTIME_OPTIONS_TOKEN,
  REALTIME_PUBSUB_TOKEN
} from '../constants/injection-tokens.constants'
import type { ResolvedRealtimeOptions } from '../config/default-options'
import type { IRealtimePubSub } from '../interfaces/realtime-pubsub.interface'
import { InMemoryPubSub } from '../pubsub/in-memory-pubsub'
import { hostMethod } from '../utils/read-host-key'
import {
  BYMAX_REALTIME_CAPABILITIES,
  CAPABILITY_CONTRACT_VERSION,
  CAPABILITY_CONTRIBUTOR_METADATA
} from './capability-contract'
import type { IRealtimeCapabilityContribution } from './capability-contract'
import { PACKAGE_VERSION } from './package-version'

/**
 * Says which features of the library are on. The names are constants; the values follow the resolved
 * options: a transport is on when the registration serves it, `realtime.reauthentication` when the
 * authenticator implements `revalidate` (the same test the service runs), `realtime.offlineQueue`
 * and `realtime.presence` when the host supplied a storage, and `realtime.cluster` when events
 * can leave this instance through a path the registration serves: a bus other than the in-memory
 * one (read by the SSE wiring only), or a Socket.IO Redis adapter (read by the WebSocket wiring
 * only), and `realtime.admin` when the admin module is registered in the same application (it
 * provides a marker this class reads as an optional dependency). Only the two transports are public, because a browser client decides from them how to
 * connect.
 */
@SetMetadata(CAPABILITY_CONTRIBUTOR_METADATA, BYMAX_REALTIME_CAPABILITIES)
@Injectable()
export class RealtimeCapabilitiesContributor {
  constructor(
    @Inject(REALTIME_OPTIONS_TOKEN) private readonly options: ResolvedRealtimeOptions,
    @Inject(REALTIME_PUBSUB_TOKEN) private readonly bus: IRealtimePubSub,
    @Optional() @Inject(REALTIME_ADMIN_MARKER_TOKEN) private readonly adminMarker?: true
  ) {}

  /**
   * The contribution `@bymax-one/nest-core` collects at bootstrap.
   *
   * @returns Plain data: one entry per declared name, no option value.
   */
  contributeCapabilities(): IRealtimeCapabilityContribution {
    const { transport, authenticator, offlineQueue, presence, websocket } = this.options
    return {
      contractVersion: CAPABILITY_CONTRACT_VERSION,
      package: '@bymax-one/nest-realtime',
      version: PACKAGE_VERSION,
      capabilities: [
        { name: 'realtime', isEnabled: true },
        { name: 'realtime.sse', isEnabled: transport !== 'websocket', isPublic: true },
        { name: 'realtime.websocket', isEnabled: transport !== 'sse', isPublic: true },
        {
          name: 'realtime.reauthentication',
          isEnabled: hostMethod(authenticator, 'revalidate') !== undefined
        },
        { name: 'realtime.offlineQueue', isEnabled: offlineQueue !== undefined },
        { name: 'realtime.presence', isEnabled: presence !== undefined },
        {
          name: 'realtime.cluster',
          isEnabled:
            (transport !== 'websocket' && !(this.bus instanceof InMemoryPubSub)) ||
            (transport !== 'sse' && websocket?.redisAdapter !== undefined)
        },
        { name: 'realtime.admin', isEnabled: this.adminMarker === true }
      ]
    }
  }
}
