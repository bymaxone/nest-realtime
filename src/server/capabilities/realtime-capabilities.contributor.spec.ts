/**
 * @fileoverview Tests for the capability contribution of the realtime library.
 * @layer composition
 *
 * Boots real Nest applications through the SSE module; the cluster case also uses the real
 * `@bymax-one/nest-core` registry. No transport does I/O.
 */
import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { CapabilitiesService } from '@bymax-one/nest-core/capabilities'
import { BymaxRealtimeModule } from '../realtime.module'
import { InMemoryPubSub } from '../pubsub/in-memory-pubsub'
import type {
  IConnectionAuthenticator,
  IOfflineQueueStorage,
  IPresenceStorage,
  IRealtimePubSub,
  SseRealtimeModuleOptions
} from '../interfaces'
import { BYMAX_REALTIME_CAPABILITIES, CAPABILITY_CONTRIBUTOR_METADATA } from './capability-contract'
import type { IRealtimeCapabilityContribution } from './capability-contract'
import { RealtimeCapabilitiesContributor } from './realtime-capabilities.contributor'

const authenticator: IConnectionAuthenticator = { authenticate: async () => null }
const revalidating: IConnectionAuthenticator = {
  authenticate: async () => null,
  revalidate: async () => true
}

/** A bus that is not the in-memory one. */
const distributedBus: IRealtimePubSub = {
  publish: async () => undefined,
  subscribe: async () => async () => undefined
}

const queue: IOfflineQueueStorage = {
  append: async () => undefined,
  retrieveSince: async () => [],
  acknowledge: async () => undefined
}

const online: IPresenceStorage = {
  setOnline: async () => undefined,
  setOffline: async () => undefined,
  isOnline: async () => false,
  listOnlineByTenant: async () => [],
  countOnline: async () => 0
}

type Options = Partial<Omit<SseRealtimeModuleOptions, 'transport'>>

/** The contribution of a module built from these options. */
async function contribute(options: Options = {}): Promise<IRealtimeCapabilityContribution> {
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxRealtimeModule.forRoot({ authenticator, ...options, transport: 'sse' })]
  }).compile()
  try {
    return moduleRef.get(RealtimeCapabilitiesContributor).contributeCapabilities()
  } finally {
    await moduleRef.close()
  }
}

const state = (c: IRealtimeCapabilityContribution): Record<string, boolean> =>
  Object.fromEntries(c.capabilities.map((e) => [e.name, e.isEnabled]))

describe('RealtimeCapabilitiesContributor', () => {
  // Always the full list, in order: a disabled feature is reported, never omitted.
  it('lists exactly the declared names in order', async () => {
    const c = await contribute()
    expect(c.capabilities.map((e) => e.name)).toEqual([...BYMAX_REALTIME_CAPABILITIES])
  })

  // The defaults: SSE only, nothing optional.
  it('reports the SSE-only defaults', async () => {
    expect(state(await contribute())).toEqual({
      realtime: true,
      'realtime.sse': true,
      'realtime.websocket': false,
      'realtime.reauthentication': false,
      'realtime.offlineQueue': false,
      'realtime.presence': false,
      'realtime.cluster': false,
      'realtime.admin': false
    })
  })

  // The same test ReauthenticationService runs, not the policy option.
  it('follows the authenticator revalidate method for reauthentication', async () => {
    const on = state(await contribute({ authenticator: revalidating }))
    expect(on['realtime.reauthentication']).toBe(true)
    const policyOnly = state(await contribute({ reauthenticationPolicy: { intervalSeconds: 60 } }))
    expect(policyOnly['realtime.reauthentication']).toBe(false)
  })

  // Presence and the offline queue are on when the host supplied a storage.
  it('reports presence and the offline queue when a storage is supplied', async () => {
    const s = state(await contribute({ presence: online, offlineQueue: queue }))
    expect([s['realtime.presence'], s['realtime.offlineQueue']]).toEqual([true, true])
  })

  // Cluster: a bus other than the in-memory one on the SSE wiring.
  it('reports cluster for a host bus, and not for the in-memory one', async () => {
    expect(state(await contribute({ pubsub: distributedBus }))['realtime.cluster']).toBe(true)
    expect(state(await contribute({ pubsub: new InMemoryPubSub() }))['realtime.cluster']).toBe(
      false
    )
  })

  // The Redis adapter belongs to the WebSocket wiring: an SSE registration never reads it, so it
  // cannot make events leave the instance.
  it('does not report cluster for a Redis adapter on an SSE registration', async () => {
    const c = await contribute({ websocket: { redisAdapter: { pubClient: {} } } })
    expect(state(c)['realtime.cluster']).toBe(false)
  })

  // Every name a contribution carries is a declared name, so the list and the code cannot drift.
  it('reports only declared names, whatever the options', async () => {
    const declared: readonly string[] = BYMAX_REALTIME_CAPABILITIES
    for (const options of [
      {},
      { pubsub: distributedBus, offlineQueue: queue, presence: online },
      { authenticator: revalidating }
    ] satisfies Options[]) {
      const names = (await contribute(options)).capabilities.map((e) => e.name)
      expect(names.every((name) => declared.includes(name))).toBe(true)
      expect(names).toHaveLength(declared.length)
    }
  })

  // Two registrations make two contributors from one library, which the core refuses at boot.
  // README documents it: a second registration is `transport: 'both'` on the first.
  it('makes the real core refuse a second registration at boot', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ capabilities: { enabled: true, maxAgeSeconds: 60 } }),
        BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator }),
        BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })
      ]
    }).compile()
    try {
      await expect(moduleRef.init()).rejects.toThrow(/two capability contributors claim one/)
    } finally {
      await moduleRef.close()
    }
  })

  // Only the two transports are public: a browser client decides from them how to connect.
  it('marks only the two transports public', async () => {
    const c = await contribute()
    expect(c.capabilities.filter((e) => e.isPublic === true).map((e) => e.name)).toEqual([
      'realtime.sse',
      'realtime.websocket'
    ])
  })

  // A contribution is data: no option value, no credential, no host name.
  it('carries no option value', async () => {
    const secret = 'sk-live-do-not-leak'
    const leaky = { authenticate: async () => null, secret }
    const c = await contribute({ authenticator: leaky, sse: { endpoint: secret } })
    expect(JSON.stringify(c)).not.toContain(secret)
    expect(Object.keys(c).sort()).toEqual(['capabilities', 'contractVersion', 'package', 'version'])
    expect(c.package).toBe('@bymax-one/nest-realtime')
    expect(c.contractVersion).toBe(1)
    expect(c.version).toBe('0.0.0')
  })

  // The core finds the class by this key.
  it('carries the contributor metadata with the declared names', () => {
    expect(
      Reflect.getMetadata(CAPABILITY_CONTRIBUTOR_METADATA, RealtimeCapabilitiesContributor)
    ).toBe(BYMAX_REALTIME_CAPABILITIES)
  })

  // One provider per registration, sync and async: the core refuses two contributors from one library.
  it('registers the contributor exactly once for forRoot and for forRootAsync', async () => {
    const base: SseRealtimeModuleOptions = { transport: 'sse', authenticator }
    for (const imported of [
      BymaxRealtimeModule.forRoot(base),
      BymaxRealtimeModule.forRootAsync({ transport: 'sse', useFactory: () => base })
    ]) {
      const registered = (imported.providers ?? []).filter(
        (provider) => provider === RealtimeCapabilitiesContributor
      )
      expect(registered).toHaveLength(1)
      const moduleRef = await Test.createTestingModule({ imports: [imported] }).compile()
      expect(moduleRef.get(RealtimeCapabilitiesContributor)).toBeInstanceOf(
        RealtimeCapabilitiesContributor
      )
      await moduleRef.close()
    }
  })

  // The real core collects it and serves the public document.
  it('reaches the public document of the real core registry', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ capabilities: { enabled: true, maxAgeSeconds: 60 } }),
        BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })
      ]
    }).compile()
    await moduleRef.init()
    try {
      // This library's whole public set with its values; the core adds entries of its own.
      // A private entry appearing here would be a leak.
      const document = moduleRef.get(CapabilitiesService).getPublicDocument()
      const ours = Object.entries(document.capabilities).filter(([name]) =>
        name.startsWith('realtime.')
      )
      expect(document.contractVersion).toBe(1)
      expect(Object.fromEntries(ours)).toEqual({
        'realtime.sse': true,
        'realtime.websocket': false
      })
    } finally {
      await moduleRef.close()
    }
  })
})
