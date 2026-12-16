/**
 * @fileoverview Tests for the capability contribution through the WebSocket module.
 * @layer composition
 *
 * The WebSocket module reuses the shared composition, so it must carry exactly the contributor the
 * root module carries: the same class from `./internal`, not a copy. The transports and the Redis
 * adapter are the cases only this module can reach.
 */
import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { RealtimeCapabilitiesContributor } from '@bymax-one/nest-realtime/internal'
import type { IRealtimeCapabilityContribution } from '@bymax-one/nest-realtime/internal'
import type {
  IConnectionAuthenticator,
  IRealtimePubSub,
  WebSocketRealtimeModuleOptions
} from '../server/interfaces'
import { BymaxRealtimeWebSocketModule } from './realtime-websocket.module'

const authenticator: IConnectionAuthenticator = { authenticate: async () => null }

/** A bus that is not the in-memory one. */
const distributedBus: IRealtimePubSub = {
  publish: async () => undefined,
  subscribe: async () => async () => undefined
}

/** The contribution of a module built from these options, sync or async. */
async function contribute(
  transport: 'websocket' | 'both',
  extra: Partial<Omit<WebSocketRealtimeModuleOptions, 'transport'>> = {},
  isAsync = false
): Promise<IRealtimeCapabilityContribution> {
  const options: WebSocketRealtimeModuleOptions = { authenticator, ...extra, transport }
  const imported = isAsync
    ? BymaxRealtimeWebSocketModule.forRootAsync({ transport, useFactory: () => options })
    : BymaxRealtimeWebSocketModule.forRoot(options)
  const moduleRef = await Test.createTestingModule({ imports: [imported] }).compile()
  try {
    return moduleRef.get(RealtimeCapabilitiesContributor).contributeCapabilities()
  } finally {
    await moduleRef.close()
  }
}

const state = (c: IRealtimeCapabilityContribution): Record<string, boolean> =>
  Object.fromEntries(c.capabilities.map((e) => [e.name, e.isEnabled]))

describe('the WebSocket module capability contribution', () => {
  // The transport decides the two public entries.
  it.each([
    ['websocket', false, true],
    ['both', true, true]
  ] as const)('transport %s: sse=%s websocket=%s', async (transport, sse, ws) => {
    for (const isAsync of [false, true]) {
      const s = state(await contribute(transport, {}, isAsync))
      expect([s['realtime.sse'], s['realtime.websocket']]).toEqual([sse, ws])
    }
  })

  // One provider per registration, for every transport, sync and async: the core refuses two
  // contributors from one library, and retrieving the class would still succeed with two.
  it.each(['websocket', 'both'] as const)(
    'registers the contributor exactly once for transport %s',
    async (transport) => {
      const options: WebSocketRealtimeModuleOptions = { authenticator, transport }
      for (const imported of [
        BymaxRealtimeWebSocketModule.forRoot(options),
        BymaxRealtimeWebSocketModule.forRootAsync({ transport, useFactory: () => options })
      ]) {
        const registered = (imported.providers ?? []).filter(
          (provider) => provider === RealtimeCapabilitiesContributor
        )
        expect(registered).toHaveLength(1)
      }
    }
  )

  // Only the two transports are public.
  it('marks only the two transports public', async () => {
    const c = await contribute('both')
    expect(c.capabilities.filter((e) => e.isPublic === true).map((e) => e.name)).toEqual([
      'realtime.sse',
      'realtime.websocket'
    ])
  })

  // A Socket.IO Redis adapter scales the WebSocket transport across instances.
  it('reports cluster when the Redis adapter is configured, and not otherwise', async () => {
    const withAdapter = await contribute('websocket', {
      websocket: { redisAdapter: { pubClient: {} } }
    })
    expect(state(withAdapter)['realtime.cluster']).toBe(true)
    expect(state(await contribute('websocket'))['realtime.cluster']).toBe(false)
  })

  // Each cluster source is read by one transport's wiring only, so each counts for the
  // registrations that serve that transport: a bus for SSE, the adapter for WebSocket.
  it.each([
    ['websocket', 'a host bus', false, { pubsub: distributedBus }],
    ['both', 'a host bus', true, { pubsub: distributedBus }],
    ['both', 'the Redis adapter', true, { websocket: { redisAdapter: { pubClient: {} } } }]
  ] as const)('transport %s with %s: cluster=%s', async (transport, _source, expected, extra) => {
    expect(state(await contribute(transport, extra))['realtime.cluster']).toBe(expected)
  })
})
