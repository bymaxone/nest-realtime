/**
 * @fileoverview The admin module wired into a real application, beside each realtime module.
 * @layer composition
 */
import { Global, Inject, Injectable, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import {
  ConnectionRegistry,
  REALTIME_ADMIN_MARKER_TOKEN,
  RedisRealtimePubSub,
  RoomRegistry
} from '@bymax-one/nest-realtime/internal'
import { FakeHash, record } from '../../test/fixtures/admin/admin-records'
import { RealtimeCapabilitiesContributor } from '../server/capabilities/realtime-capabilities.contributor'
import { BymaxRealtimeModule } from '../server/realtime.module'
import { BymaxRealtimeWebSocketModule } from '../websocket/realtime-websocket.module'
import { BymaxRealtimeAdminModule } from './realtime-admin.module'
import { RealtimeInspectionService } from './realtime-inspection.service'
import { RealtimeTestEmitService } from './realtime-test-emit.service'
import { REALTIME_ADMIN_AUDIT } from './admin-options'
import type { AdminAuditEntry } from './admin.interface'

const authenticator = { authenticate: async () => null }

/** An application with the SSE module and the admin module. */
async function application(admin = BymaxRealtimeAdminModule.forRoot()) {
  const module = await Test.createTestingModule({
    imports: [BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator }), admin]
  }).compile()
  await module.init()
  return module
}

describe('BymaxRealtimeAdminModule', () => {
  // The services are built on what the global realtime module exports.
  it('resolves the service beside the SSE module', async () => {
    const module = await application()
    const inspection = module.get(RealtimeInspectionService)
    expect(inspection.getInstanceSummary()).toMatchObject({ connections: { total: 0 } })
    expect(inspection.describeConfig()).toMatchObject({
      transport: 'sse',
      isPubSubDistributed: false,
      isPubSubReady: true,
      bounds: { snapshotIntervalMs: null }
    })
    await module.close()
  })

  // Both ways of wiring the WebSocket module give the admin module the same registries.
  it.each([
    BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator }),
    BymaxRealtimeWebSocketModule.forRootAsync({
      transport: 'websocket',
      useFactory: () => ({ transport: 'websocket', authenticator })
    })
  ])('resolves beside the WebSocket module (%#)', async (realtime) => {
    const module = await Test.createTestingModule({
      imports: [realtime, BymaxRealtimeAdminModule.forRoot()]
    }).compile()
    module
      .get(ConnectionRegistry, { strict: false })
      .register(record({ connectionId: 'w1', userId: 'u1', transport: 'websocket' }))
    module.get(RoomRegistry, { strict: false }).join('w1', 'lobby')
    expect(module.get(RealtimeInspectionService).getInstanceSummary()).toMatchObject({
      connections: { total: 1, sse: 0, websocket: 1 },
      rooms: 1
    })
    await module.close()
  })

  // A factory may inject from a module it imports.
  it('takes its options from a factory', async () => {
    const hash = new FakeHash()
    @Module({ providers: [{ provide: 'HASH', useValue: hash }], exports: ['HASH'] })
    class HashModule {}
    const module = await application(
      BymaxRealtimeAdminModule.forRootAsync({
        imports: [HashModule],
        inject: ['HASH'],
        useFactory: (client: FakeHash) => ({ snapshots: { client, key: 'k' } })
      })
    )
    expect(module.get(RealtimeInspectionService).describeConfig().bounds.snapshotIntervalMs).toBe(
      10_000
    )
    await module.close()
    expect(hash.calls).toEqual(['hset', 'hdel'])
  })

  // Without an inject list or imports, the factory is still called.
  it('takes its options from a factory with nothing to inject', async () => {
    const module = await application(
      BymaxRealtimeAdminModule.forRootAsync({ useFactory: () => ({}) })
    )
    expect(
      module.get(RealtimeInspectionService).describeConfig().bounds.snapshotIntervalMs
    ).toBeNull()
    await module.close()
  })

  // A wrong option stops the boot in both forms.
  it('refuses wrong options at boot', async () => {
    const snapshots = { client: {}, key: 'k' } as never
    expect(() => BymaxRealtimeAdminModule.forRoot({ snapshots })).toThrow(
      'REALTIME_INVALID_OPTIONS'
    )
    await expect(
      application(BymaxRealtimeAdminModule.forRootAsync({ useFactory: () => ({ snapshots }) }))
    ).rejects.toThrow('REALTIME_INVALID_OPTIONS')
  })

  // Global only when asked.
  it('is global only when asked', () => {
    expect(BymaxRealtimeAdminModule.forRoot().global).toBe(false)
    expect(BymaxRealtimeAdminModule.forRoot({ isGlobal: true }).global).toBe(true)
    expect(BymaxRealtimeAdminModule.forRootAsync({ useFactory: () => ({}) }).global).toBe(false)
    expect(
      BymaxRealtimeAdminModule.forRootAsync({ isGlobal: true, useFactory: () => ({}) }).global
    ).toBe(true)
  })

  // An application that does not import the module has none of its services.
  it('provides nothing to an application that does not wire it', async () => {
    const module = await Test.createTestingModule({
      imports: [BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })]
    }).compile()
    expect(() => module.get(RealtimeInspectionService, { strict: false })).toThrow()
    await module.close()
  })

  // A bus of the host's own is a distributed one.
  it('reports a distributed bus', async () => {
    const module = await Test.createTestingModule({
      imports: [
        BymaxRealtimeModule.forRoot({
          transport: 'sse',
          authenticator,
          pubsub: { publish: async () => {}, subscribe: async () => async () => {} } as never
        }),
        BymaxRealtimeAdminModule.forRoot()
      ]
    }).compile()
    expect(module.get(RealtimeInspectionService).describeConfig().isPubSubDistributed).toBe(true)
    expect(RedisRealtimePubSub).toBeDefined()
    await module.close()
  })

  // The service is exported: a provider of the application's own module can inject it.
  it('exports the service to the module that imports it', async () => {
    @Injectable()
    class Consumer {
      constructor(
        @Inject(RealtimeInspectionService) readonly inspection: RealtimeInspectionService
      ) {}
    }
    @Module({ imports: [BymaxRealtimeAdminModule.forRoot()], providers: [Consumer] })
    class Application {}
    const module = await Test.createTestingModule({
      imports: [BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator }), Application]
    }).compile()
    await module.init()
    expect(module.get(Consumer, { strict: false }).inspection).toBeInstanceOf(
      RealtimeInspectionService
    )
    await module.close()
  })

  /** A module that provides an audit sink, and the entries it was given. */
  function auditModule(isGlobal: boolean) {
    const entries: AdminAuditEntry[] = []
    const sink = { record: async (entry: AdminAuditEntry) => void entries.push(entry) }
    @Module({
      providers: [{ provide: REALTIME_ADMIN_AUDIT, useValue: sink }],
      exports: [REALTIME_ADMIN_AUDIT]
    })
    class AuditModule {}
    if (isGlobal) Global()(AuditModule)
    return { AuditModule, entries }
  }

  const call = {
    tenantId: 't1',
    actor: { id: 'admin-1' },
    target: { kind: 'tenant' },
    event: 'check.ping',
    payload: {}
  } as const

  // Scenario: the sink comes from a module listed in `imports`, or from a global one. Expected: the test emit
  // goes through the real transport and is recorded twice, and the configuration says it is wired.
  it.each(['forRoot imports', 'forRootAsync imports', 'a global module'])(
    'records a test emit in the sink given by %s',
    async (way) => {
      const { AuditModule, entries } = auditModule(way === 'a global module')
      const admin =
        way === 'forRootAsync imports'
          ? BymaxRealtimeAdminModule.forRootAsync({
              imports: [AuditModule],
              useFactory: () => ({})
            })
          : BymaxRealtimeAdminModule.forRoot(
              way === 'forRoot imports' ? { imports: [AuditModule] } : {}
            )
      const module = await Test.createTestingModule({
        imports: [
          BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator }),
          ...(way === 'a global module' ? [AuditModule] : []),
          admin
        ]
      }).compile()
      await module.init()

      await expect(module.get(RealtimeTestEmitService).emit(call)).resolves.toMatchObject({
        localConnections: 0,
        isPublishedToCluster: false
      })

      expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'succeeded'])
      expect(module.get(RealtimeInspectionService).describeConfig().testEmit.isConfigured).toBe(
        true
      )
      await module.close()
    }
  )

  // Scenario: no sink anywhere. Expected: the application boots, the call is refused, and the configuration says
  // no test emit is wired.
  it('boots without a sink and refuses the test emit', async () => {
    const module = await application()

    await expect(module.get(RealtimeTestEmitService).emit(call)).rejects.toMatchObject({
      status: 503
    })

    expect(module.get(RealtimeInspectionService).describeConfig().testEmit.isConfigured).toBe(false)
    await module.close()
  })

  describe('realtime.admin capability', () => {
    const adminEnabled = (module: Awaited<ReturnType<typeof application>>): boolean =>
      module
        .get(RealtimeCapabilitiesContributor)
        .contributeCapabilities()
        .capabilities.find((entry) => entry.name === 'realtime.admin')?.isEnabled ?? false

    // The default, non-global registration must still reach the global realtime module.
    it.each([
      ['forRoot', BymaxRealtimeAdminModule.forRoot()],
      ['forRoot, global', BymaxRealtimeAdminModule.forRoot({ isGlobal: true })],
      ['forRootAsync', BymaxRealtimeAdminModule.forRootAsync({ useFactory: () => ({}) })],
      [
        'forRootAsync, global',
        BymaxRealtimeAdminModule.forRootAsync({ isGlobal: true, useFactory: () => ({}) })
      ]
    ])('is enabled with the admin module registered by %s', async (_name, admin) => {
      const module = await application(admin)
      try {
        expect(adminEnabled(module)).toBe(true)
      } finally {
        await module.close()
      }
    })

    // Not mounted is a fact the operator can rely on: the flag is off.
    it('is disabled when no admin module is registered', async () => {
      const module = await Test.createTestingModule({
        imports: [BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })]
      }).compile()
      await module.init()
      try {
        expect(adminEnabled(module)).toBe(false)
      } finally {
        await module.close()
      }
    })

    // The admin module beside the WebSocket module reaches its contributor the same way.
    it('is enabled beside the WebSocket module', async () => {
      const module = await Test.createTestingModule({
        imports: [
          BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator }),
          BymaxRealtimeAdminModule.forRoot()
        ]
      }).compile()
      await module.init()
      try {
        expect(adminEnabled(module)).toBe(true)
      } finally {
        await module.close()
      }
    })

    // The core refuses a second contributor from one library; registering the admin module twice
    // must neither duplicate the marker nor the contributor, so the boot succeeds.
    it('registering the admin module twice yields one marker and one contributor', async () => {
      const module = await Test.createTestingModule({
        imports: [
          BymaxCoreModule.forRoot({ capabilities: { enabled: true, maxAgeSeconds: 60 } }),
          BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator }),
          BymaxRealtimeAdminModule.forRoot(),
          BymaxRealtimeAdminModule.forRoot({ isGlobal: true })
        ]
      }).compile()
      try {
        await module.init()
        expect(adminEnabled(module)).toBe(true)
        expect(module.get(REALTIME_ADMIN_MARKER_TOKEN, { strict: false })).toBe(true)
      } finally {
        await module.close()
      }
    })
  })
})
