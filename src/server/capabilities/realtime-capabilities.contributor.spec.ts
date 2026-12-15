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
import type { BymaxRealtimeModuleOptions, IRealtimePubSub } from '../interfaces'
import { BYMAX_REALTIME_CAPABILITIES, CAPABILITY_CONTRIBUTOR_METADATA } from './capability-contract'
import type { IRealtimeCapabilityContribution } from './capability-contract'
import { RealtimeCapabilitiesContributor } from './realtime-capabilities.contributor'

const authenticator = { authenticate: async () => null }
const revalidating = { authenticate: async () => null, revalidate: async () => true }

/** A bus that is not the in-memory one. */
const fn = async (): Promise<undefined> => undefined

const distributedBus: IRealtimePubSub = {
  publish: async () => undefined,
  subscribe: async () => async () => undefined
} as unknown as IRealtimePubSub

/** The contribution of a module built from these options. */
async function contribute(
  options: Record<string, unknown>
): Promise<IRealtimeCapabilityContribution> {
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxRealtimeModule.forRoot({ authenticator, ...options } as never)]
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
    const c = await contribute({ transport: 'sse' })
    expect(c.capabilities.map((e) => e.name)).toEqual([...BYMAX_REALTIME_CAPABILITIES])
  })

  // The defaults: SSE only, nothing optional.
  it('reports the SSE-only defaults', async () => {
    expect(state(await contribute({ transport: 'sse' }))).toEqual({
      realtime: true,
      'realtime.sse': true,
      'realtime.websocket': false,
      'realtime.reauthentication': false,
      'realtime.offlineQueue': false,
      'realtime.presence': false,
      'realtime.cluster': false
    })
  })

  // The same test ReauthenticationService runs, not the policy option.
  it('follows the authenticator revalidate method for reauthentication', async () => {
    const on = state(await contribute({ transport: 'sse', authenticator: revalidating }))
    expect(on['realtime.reauthentication']).toBe(true)
    const policyOnly = state(
      await contribute({ transport: 'sse', reauthenticationPolicy: { intervalMs: 60_000 } })
    )
    expect(policyOnly['realtime.reauthentication']).toBe(false)
  })

  // Presence and the offline queue are on when the host supplied a storage.
  it('reports presence and the offline queue when a storage is supplied', async () => {
    const queue = { append: fn, retrieveSince: fn, acknowledge: fn } as never
    const online = {
      setOnline: fn,
      setOffline: fn,
      isOnline: fn,
      listOnlineByTenant: fn,
      countOnline: fn
    } as never
    const s = state(await contribute({ transport: 'sse', presence: online, offlineQueue: queue }))
    expect([s['realtime.presence'], s['realtime.offlineQueue']]).toEqual([true, true])
  })

  // Cluster: a bus other than the in-memory one, or a Socket.IO Redis adapter.
  it('reports cluster for a host bus, and not for the in-memory one', async () => {
    expect(
      state(await contribute({ transport: 'sse', pubsub: distributedBus }))['realtime.cluster']
    ).toBe(true)
    expect(
      state(await contribute({ transport: 'sse', pubsub: new InMemoryPubSub() }))[
        'realtime.cluster'
      ]
    ).toBe(false)
  })

  // Only the two transports are public: a browser client decides from them how to connect.
  it('marks only the two transports public', async () => {
    const c = await contribute({ transport: 'sse' })
    expect(c.capabilities.filter((e) => e.isPublic === true).map((e) => e.name)).toEqual([
      'realtime.sse',
      'realtime.websocket'
    ])
  })

  // A contribution is data: no option value, no credential, no host name.
  it('carries no option value', async () => {
    const secret = 'sk-live-do-not-leak'
    const c = await contribute({
      transport: 'sse',
      authenticator: { authenticate: async () => null, secret },
      sse: { endpoint: secret }
    })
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

  // Exactly one instance per registration, sync and async.
  it('is registered once for forRoot and for forRootAsync', async () => {
    const base: BymaxRealtimeModuleOptions = { transport: 'sse', authenticator } as never
    for (const imported of [
      BymaxRealtimeModule.forRoot(base as never),
      BymaxRealtimeModule.forRootAsync({ transport: 'sse', useFactory: () => base } as never)
    ]) {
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
        BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator } as never)
      ]
    }).compile()
    await moduleRef.init()
    try {
      expect(moduleRef.get(CapabilitiesService).getPublicDocument()).toMatchObject({
        contractVersion: 1,
        capabilities: expect.objectContaining({ 'realtime.sse': true, 'realtime.websocket': false })
      })
    } finally {
      await moduleRef.close()
    }
  })
})
