/**
 * @fileoverview A host module can register the contributor and the indicator as plain providers.
 * @layer observability
 *
 * The realtime module is global and exports what they inject, so the host wires nothing else. Without the
 * tally in the exports, Nest fails the host's boot with an unresolved dependency.
 */
import { Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BYMAX_METRICS_REGISTRY, BymaxCoreModule } from '@bymax-one/nest-core'
import { Registry } from '@prometheus-io/client'
import { BymaxRealtimeModule } from '../server/realtime.module'
import { RealtimeMetrics } from './realtime-metrics'
import { RealtimePubSubHealthIndicator } from './realtime-health'

@Module({ providers: [RealtimeMetrics, RealtimePubSubHealthIndicator] })
class HostModule {}

describe('observability providers in a host module', () => {
  it('resolve from what the realtime module exports', async () => {
    const module = await Test.createTestingModule({
      imports: [
        BymaxRealtimeModule.forRoot({
          transport: 'sse',
          authenticator: { authenticate: async () => null }
        }),
        HostModule
      ]
    }).compile()
    const registry = new Registry()
    module.get(RealtimeMetrics).registerMetrics(registry)
    expect((await registry.getMetricsAsJSON()).length).toBe(6)
    await expect(module.get(RealtimePubSubHealthIndicator).check()).resolves.toEqual({
      status: 'up'
    })
    await module.close()
  })

  // Scenario: nest-core serves metrics and discovers the contributor. Expected: the realtime collectors land on the very
  // registry the scrape endpoint reads, which is a `@prometheus-io/client` one.
  it('registers on the registry nest-core serves', async () => {
    const module = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        BymaxRealtimeModule.forRoot({
          transport: 'sse',
          authenticator: { authenticate: async () => null }
        }),
        HostModule
      ]
    }).compile()
    await module.init()

    const registry = module.get<Registry>(BYMAX_METRICS_REGISTRY, { strict: false })

    expect(registry).toBeInstanceOf(Registry)
    expect(registry.getSingleMetric('bymax_realtime_connections')).toBeDefined()
    await module.close()
  })
})
