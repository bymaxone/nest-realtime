/**
 * @fileoverview The realtime modules inside a code-first GraphQL application. The GraphQL and Apollo
 * explorers read `instance.constructor` of every provider, so a provider value without one stops the
 * application at boot.
 * @layer e2e
 */
import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import { Logger } from '@nestjs/common'
import type { DynamicModule, INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { BymaxRealtimeModule } from '../../src/server/realtime.module'
import type { IConnectionAuthenticator } from '../../src/server/interfaces/connection-authenticator.interface'
import { BymaxRealtimeWebSocketModule } from '../../src/websocket/realtime-websocket.module'
import { RealtimeIoAdapter } from '../../src/websocket/transports/websocket/realtime-io-adapter'

// Loaded without their declarations, which import packages this repository does not install
// (`ts-morph`, `@apollo/gateway`), so a static import fails the typecheck.
const { ApolloDriver } = jest.requireActual<{ ApolloDriver: unknown }>('@nestjs/apollo')
const { GraphQLModule, Query, Resolver } = jest.requireActual<{
  GraphQLModule: { forRoot(options: object): DynamicModule }
  Query: (returns: () => unknown) => MethodDecorator
  Resolver: () => ClassDecorator
}>('@nestjs/graphql')

const authenticator: IConnectionAuthenticator = { authenticate: async () => null }

@Resolver()
class PingResolver {
  @Query(() => String)
  ping(): string {
    return 'pong'
  }
}

const WEBSOCKET = 'the WebSocket module'

const cases: ReadonlyArray<readonly [string, () => DynamicModule]> = [
  ['forRoot', () => BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })],
  [
    'forRootAsync',
    () =>
      BymaxRealtimeModule.forRootAsync({
        transport: 'sse',
        useFactory: () => ({ transport: 'sse', authenticator })
      })
  ],
  [WEBSOCKET, () => BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator })]
]

let app: INestApplication | undefined

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

afterEach(async () => {
  await app?.close()
  app = undefined
})

describe('a code-first GraphQL application', () => {
  // Scenario: the application imports GraphQL and one realtime module. Expected: it boots and
  // answers a query.
  it.each(cases)('boots with %s and answers a query', async (name, realtime) => {
    const module = await Test.createTestingModule({
      imports: [GraphQLModule.forRoot({ driver: ApolloDriver, autoSchemaFile: true }), realtime()],
      providers: [PingResolver]
    }).compile()
    app = module.createNestApplication()
    if (name === WEBSOCKET) app.useWebSocketAdapter(new RealtimeIoAdapter(app))
    await app.listen(0)
    const port = (app.getHttpServer().address() as AddressInfo).port

    const response = await request(`http://127.0.0.1:${port}`)
      .post('/graphql')
      .send({ query: '{ ping }' })

    expect(response.body).toEqual({ data: { ping: 'pong' } })
  })
})
