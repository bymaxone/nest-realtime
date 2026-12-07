/**
 * @fileoverview Every provider the realtime modules register has a `constructor`. Libraries that walk
 * the providers of an application (GraphQL, Apollo, CQRS) read it without checking.
 * @layer composition
 */
import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import { ModulesContainer } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import {
  REALTIME_HOOKS_TOKEN,
  REALTIME_OPTIONS_TOKEN
} from '../server/constants/injection-tokens.constants'
import type { IConnectionAuthenticator } from '../server/interfaces/connection-authenticator.interface'
import { BymaxRealtimeModule } from '../server/realtime.module'
import { BymaxRealtimeWebSocketModule } from './realtime-websocket.module'

const authenticator: IConnectionAuthenticator = { authenticate: async () => null }

const cases: ReadonlyArray<readonly [string, () => DynamicModule]> = [
  ['forRoot over SSE', () => BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })],
  [
    'forRootAsync over SSE',
    () =>
      BymaxRealtimeModule.forRootAsync({
        transport: 'sse',
        useFactory: () => ({ transport: 'sse', authenticator })
      })
  ],
  [
    'the WebSocket module',
    () => BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator })
  ],
  [
    'forRootAsync over WebSocket only',
    () =>
      BymaxRealtimeWebSocketModule.forRootAsync({
        transport: 'websocket',
        useFactory: () => ({ transport: 'websocket', authenticator })
      })
  ],
  [
    'the WebSocket module, async, over both',
    () =>
      BymaxRealtimeWebSocketModule.forRootAsync({
        transport: 'both',
        useFactory: () => ({ transport: 'both', authenticator })
      })
  ]
]

/** Compile an application holding `realtime` and return every provider instance, by token. */
async function instances(realtime: DynamicModule): Promise<Array<[unknown, object]>> {
  const module = await Test.createTestingModule({ imports: [realtime] }).compile()
  const found: Array<[unknown, object]> = []
  for (const each of module.get(ModulesContainer).values()) {
    for (const [token, wrapper] of each.providers) {
      const instance: unknown = wrapper.instance
      if (typeof instance === 'object' && instance !== null) found.push([token, instance])
    }
  }
  await module.close()
  return found
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

describe('the providers of the realtime modules', () => {
  // Scenario: an application imports a realtime module. Expected: no provider instance lacks a
  // `constructor`.
  it.each(cases)('all have a constructor with %s', async (_name, realtime) => {
    const without = (await instances(realtime()))
      .filter(([, instance]) => typeof instance.constructor !== 'function')
      .map(([token]) => String(token))

    expect(without).toEqual([])
  })

  // Scenario: the options and the empty hook table are read back. Expected: their `constructor` is
  // not one of their keys and they still inherit nothing.
  it.each(cases)('keep the records without a prototype with %s', async (_name, realtime) => {
    const found = await instances(realtime())
    const records = found.filter(
      ([token]) => token === REALTIME_OPTIONS_TOKEN || token === REALTIME_HOOKS_TOKEN
    )

    expect(records).toHaveLength(2)
    for (const [, record] of records) {
      expect(Object.getPrototypeOf(record)).toBeNull()
      expect(Object.keys(record)).not.toContain('constructor')
      expect(Object.getOwnPropertyDescriptor(record, 'constructor')).toEqual({
        value: Object,
        writable: false,
        enumerable: false,
        configurable: false
      })
    }
  })

  // Scenario: the host's configuration carries a key named `constructor`, as a parsed file can.
  // Expected: the options hold `Object` under it, not the host's value.
  it('replace a constructor key of the host options', async () => {
    const options = { transport: 'sse', authenticator, constructor: 'from a file' } as const

    const found = await instances(BymaxRealtimeModule.forRoot(options))
    const [, record] = found.find(([token]) => token === REALTIME_OPTIONS_TOKEN) ?? []

    expect(Object.getOwnPropertyDescriptor(record, 'constructor')).toEqual({
      value: Object,
      writable: false,
      enumerable: false,
      configurable: false
    })
  })
})
