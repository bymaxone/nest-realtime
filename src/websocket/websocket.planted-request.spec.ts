/**
 * @fileoverview A key planted on `Object.prototype` while a request is served changes nothing in the response, over real servers.
 * @layer transport
 *
 * The `cors` package, engine.io and Socket.IO copy what they are given into fresh objects and read names from the
 * copy, so a planted key is read at request time and not only at boot. Each row plants one key while the request is
 * asked and compares the answer with the one given without it: the response headers of a handshake and of a preflight
 * on the WebSocket transport, and the headers of an SSE response, which the library gives no CORS headers.
 */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { Logger } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { Server } from 'socket.io'
import request from 'supertest'
import { BymaxRealtimeModule } from '../server/realtime.module'
import { unplant } from '../../test/support/builtin-plant'
import { BymaxRealtimeWebSocketModule } from './realtime-websocket.module'
import { RealtimeIoAdapter } from './transports/websocket/realtime-io-adapter'

jest.setTimeout(30_000)

/**
 * How long one request may go unanswered. A request a defect leaves hanging fails its test at this bound, well inside the
 * test timeout, and is aborted, so the server's close in `afterAll` does not wait on its socket.
 */
const REQUEST_MS = 5_000

const GOOD = 'https://good.example'
const EVIL = 'https://evil.example'
const authenticator = { authenticate: async () => ({ userId: 'u1' }) }

/** What each key would do if it were read: it opens CORS, exposes a header, caches a preflight or sets a cookie. */
const PLANTED: Readonly<Record<string, unknown>> = {
  credentials: true,
  exposedHeaders: ['X-Evil'],
  allowedHeaders: ['X-Evil'],
  headers: ['X-Evil'],
  maxAge: '999',
  preflightContinue: true,
  optionsSuccessStatus: 200,
  cookie: true,
  perMessageDeflate: true,
  addTrailingSlash: false
}

/** `values` planted on `Object.prototype` while `run` runs; they are taken away again when it settles. */
async function whilePlanted<T>(values: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(Object.prototype, name, {
      value,
      configurable: true,
      enumerable: true,
      writable: true
    })
  }
  try {
    return await run()
  } finally {
    for (const name of Object.keys(values)) unplant(Object.prototype, name)
  }
}

/** A cookie with the session id taken out, since it is new on every handshake and what the attributes follow is the point. */
const withoutSessionId = (cookies: unknown): unknown =>
  Array.isArray(cookies)
    ? cookies.map((cookie: string) => cookie.replace(/^([^=]+=)[^;]*/, '$1<id>'))
    : cookies

/** The headers of a response that name CORS or set a cookie, and its status. */
const interesting = (
  status: number,
  headers: Record<string, unknown>
): Record<string, unknown> => ({
  status,
  ...Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => name.startsWith('access-control') || name === 'set-cookie')
      .map(([name, value]) => [name, name === 'set-cookie' ? withoutSessionId(value) : value])
  )
})

/** A port nothing listens on now. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })

describe('the WebSocket transport, with a key planted while a request is served', () => {
  let app: INestApplication | undefined
  let port: number

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const module = await Test.createTestingModule({
      imports: [
        BymaxRealtimeWebSocketModule.forRoot({
          transport: 'websocket',
          authenticator,
          websocket: { cors: { origin: [GOOD] } }
        })
      ]
    }).compile()
    app = module.createNestApplication()
    app.useWebSocketAdapter(new RealtimeIoAdapter(app))
    await app.listen(0)
    port = (app.getHttpServer().address() as AddressInfo).port
  })

  afterAll(async () => {
    // A setup that failed leaves nothing to close, and closing it would hide the failure behind its own.
    await app?.close()
    jest.restoreAllMocks()
  })

  const handshake = async (origin: string): Promise<Record<string, unknown>> => {
    const response = await request(`http://127.0.0.1:${port}`)
      .get('/socket.io/?EIO=4&transport=polling')
      .timeout(REQUEST_MS)
      .set('Origin', origin)
    return interesting(response.status, response.headers)
  }

  const preflight = async (origin: string): Promise<Record<string, unknown>> => {
    const response = await request(`http://127.0.0.1:${port}`)
      .options('/socket.io/?EIO=4&transport=polling')
      .timeout(REQUEST_MS)
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-client')
    return interesting(response.status, response.headers)
  }

  // Scenario: the server with nothing planted. Expected: it answers the allowed origin with its own header and no other.
  it('answers a handshake and a preflight from the allowed origin when nothing is planted', async () => {
    const shaken = await handshake(GOOD)
    const asked = await handshake(EVIL)

    expect(shaken).toStrictEqual({ status: 200, 'access-control-allow-origin': GOOD })
    expect(asked).toStrictEqual({ status: 200 })
    expect(await preflight(GOOD)).toMatchObject({ 'access-control-allow-origin': GOOD })
  })

  // Scenario: one key planted while a handshake is asked from the allowed origin, and from another. Expected: refused with
  // a 500 and nothing else, so no credentials, exposed header or cookie appears: the keys the packages read when they copy
  // the options are not read at all.
  it.each(Object.keys(PLANTED))('refuses a handshake with %s planted', async (key) => {
    const planted = await whilePlanted({ [key]: PLANTED[key] }, async () => [
      await handshake(GOOD),
      await handshake(EVIL)
    ])

    expect(planted).toStrictEqual([{ status: 500 }, { status: 500 }])
  })

  // Scenario: the same for a preflight, which the cors package would otherwise answer by itself.
  it.each(Object.keys(PLANTED))('refuses a preflight with %s planted', async (key) => {
    const planted = await whilePlanted({ [key]: PLANTED[key] }, () => preflight(GOOD))

    expect(planted).toStrictEqual({ status: 500 })
  })

  // Scenario: a function planted under `allowRequest`, which engine.io calls on each handshake when it finds one.
  // Expected: it is never called, and the handshake is refused.
  it('does not call a planted allowRequest', async () => {
    const calls: unknown[] = []

    const planted = await whilePlanted(
      {
        allowRequest: (_request: unknown, done: (error: null, ok: boolean) => void) => (
          calls.push('planted'),
          done(null, false)
        )
      },
      () => handshake(GOOD)
    )

    expect(calls).toStrictEqual([])
    expect(planted).toStrictEqual({ status: 500 })
  })
})

describe('the SSE transport, with a key planted while a request is served', () => {
  let app: INestApplication | undefined
  let port: number

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const module = await Test.createTestingModule({
      imports: [BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })]
    }).compile()
    app = module.createNestApplication()
    await app.listen(0)
    port = (app.getHttpServer().address() as AddressInfo).port
  })

  afterAll(async () => {
    // A setup that failed leaves nothing to close, and closing it would hide the failure behind its own.
    await app?.close()
    jest.restoreAllMocks()
  })

  /** Opens the stream, takes the status and the headers, and closes it. */
  const open = (origin: string): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${port}/realtime/sse`,
        { headers: { Origin: origin, Accept: 'text/event-stream' } },
        (response) => {
          resolve(interesting(response.statusCode ?? 0, response.headers))
          response.destroy()
        }
      )
      req.setTimeout(REQUEST_MS, () => req.destroy(new Error(`no response in ${REQUEST_MS} ms`)))
      req.on('error', reject)
    })

  // Scenario: one key planted while the stream is opened with an Origin header. Expected: the library gives the SSE
  // response no CORS header, with the key or without it: cross-origin access to the stream is the host's, through
  // `app.enableCors`.
  it.each(Object.keys(PLANTED))('gives the stream no CORS header with %s planted', async (key) => {
    const baseline = await open(GOOD)

    const planted = await whilePlanted({ [key]: PLANTED[key] }, () => open(GOOD))

    expect(planted).toStrictEqual(baseline)
    expect(Object.keys(planted).filter((name) => name.startsWith('access-control'))).toStrictEqual(
      []
    )
    expect(planted.status).toBe(200)
  })
})

describe('the cors block Nest hands the adapter, with a key planted while a request is served', () => {
  let app: INestApplication | undefined
  let port: number
  let server: Server | undefined

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const module = await Test.createTestingModule({
      imports: [BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator })]
    }).compile()
    app = module.createNestApplication()
    // The block comes from the options Nest passes for a gateway, since the module has no `websocket.cors`. The server
    // listens on a port of its own: Nest refuses a second server on the application's HTTP server under the same path.
    port = await freePort()
    server = new RealtimeIoAdapter(app).createIOServer(port, {
      cors: { origin: [GOOD] }
    } as never) as Server
  })

  afterAll(async () => {
    await server?.close()
    // A setup that failed leaves nothing to close, and closing it would hide the failure behind its own.
    await app?.close()
    jest.restoreAllMocks()
  })

  const handshake = async (): Promise<Record<string, unknown>> => {
    const response = await request(`http://127.0.0.1:${port}`)
      .get('/socket.io/?EIO=4&transport=polling')
      .timeout(REQUEST_MS)
      .set('Origin', GOOD)
    return interesting(response.status, response.headers)
  }

  // Scenario: nothing planted, with the block Nest handed over. Expected: it allows the origin it names.
  it('answers the origin the block allows when nothing is planted', async () => {
    expect(await handshake()).toStrictEqual({ status: 200, 'access-control-allow-origin': GOOD })
  })

  // Scenario: one key planted while a handshake is asked from the origin the block allows. Expected: refused.
  it.each(['credentials', 'exposedHeaders', 'cookie'])(
    'refuses a handshake with %s planted',
    async (key) => {
      const planted = await whilePlanted({ [key]: PLANTED[key] }, handshake)

      expect(planted).toStrictEqual({ status: 500 })
    }
  )
})

/** Keys that a cookie, and the compression of the response, would read: planted one at a time. */
const NESTED_PLANTED: Readonly<Record<string, unknown>> = {
  domain: 'evil.example',
  secure: true,
  maxAge: 999,
  expires: new Date('2099-01-01T00:00:00Z'),
  partitioned: true,
  priority: 'high',
  credentials: true,
  exposedHeaders: ['X-Evil'],
  allowedHeaders: ['X-Evil']
}

/** The options Nest can hand the adapter for a gateway, each in a form `cors` or engine.io copy again. */
const GATEWAY_OPTIONS: ReadonlyArray<
  readonly [string, () => object, (headers: Record<string, unknown>) => void]
> = [
  [
    'a cors function',
    () => ({
      cors: (_request: unknown, done: (error: null, options: object) => void) =>
        done(null, { origin: [GOOD] })
    }),
    (headers) => expect(headers).toStrictEqual({ status: 200, 'access-control-allow-origin': GOOD })
  ],
  [
    'cors: true',
    () => ({ cors: true }),
    (headers) => expect(headers).toStrictEqual({ status: 200, 'access-control-allow-origin': '*' })
  ],
  [
    'a cookie object',
    () => ({ cors: { origin: [GOOD] }, cookie: { name: 'io' } }),
    (headers) =>
      expect(headers['set-cookie']).toStrictEqual(['io=<id>; Path=/; HttpOnly; SameSite=Lax'])
  ],
  [
    'cookie: true',
    () => ({ cors: { origin: [GOOD] }, cookie: true }),
    (headers) =>
      expect(headers['set-cookie']).toStrictEqual(['io=<id>; Path=/; HttpOnly; SameSite=Lax'])
  ]
]

describe.each(GATEWAY_OPTIONS)(
  'the options Nest hands the adapter as %s, with a key planted while a request is served',
  (_name, build, expectClean) => {
    let app: INestApplication | undefined
    let port: number
    let server: Server | undefined

    beforeAll(async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
      const module = await Test.createTestingModule({
        imports: [BymaxRealtimeWebSocketModule.forRoot({ transport: 'websocket', authenticator })]
      }).compile()
      app = module.createNestApplication()
      port = await freePort()
      server = new RealtimeIoAdapter(app).createIOServer(port, build() as never) as Server
    })

    afterAll(async () => {
      await server?.close()
      // A setup that failed leaves nothing to close, and closing it would hide the failure behind its own.
      await app?.close()
      jest.restoreAllMocks()
    })

    const handshake = async (): Promise<Record<string, unknown>> => {
      const response = await request(`http://127.0.0.1:${port}`)
        .get('/socket.io/?EIO=4&transport=polling')
        .timeout(REQUEST_MS)
        .set('Origin', GOOD)
      return interesting(response.status, response.headers)
    }

    const preflight = async (): Promise<Record<string, unknown>> => {
      const response = await request(`http://127.0.0.1:${port}`)
        .options('/socket.io/?EIO=4&transport=polling')
        .timeout(REQUEST_MS)
        .set('Origin', GOOD)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'x-client')
      return interesting(response.status, response.headers)
    }

    // Scenario: nothing planted. Expected: the answer is what that form of the option means, so the keys the adapter gives
    // each form did not override a default beside them (the cookie keeps its name, path, http-only and same-site).
    it('answers as the option means when nothing is planted', async () => {
      expectClean(await handshake())
    })

    // Scenario: one key planted while a handshake and a preflight are asked. Expected: both are refused with a 500.
    it.each(Object.keys(NESTED_PLANTED))('refuses a request with %s planted', async (key) => {
      const planted = await whilePlanted({ [key]: NESTED_PLANTED[key] }, async () => [
        await handshake(),
        await preflight()
      ])

      expect(planted).toStrictEqual([{ status: 500 }, { status: 500 }])
    })

    // Scenario: a function planted under `encode`, which the cookie package calls on the value it writes. Expected: it is
    // never called, since the request is refused first.
    it('does not call a planted encode', async () => {
      const calls: unknown[] = []

      await whilePlanted({ encode: (value: string) => (calls.push('planted'), value) }, handshake)

      expect(calls).toStrictEqual([])
    })
  }
)
