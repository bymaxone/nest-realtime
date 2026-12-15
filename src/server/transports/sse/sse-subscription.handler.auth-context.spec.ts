/**
 * @fileoverview Unit tests for SseSubscriptionHandler — auth context and connection registration.
 * @layer transport
 *
 * Covers everything the handler derives from the HTTP request before the stream exists:
 * the client IP, header normalization, cookie and query parsing, the tenant resolver,
 * and the parameters handed to `registerConnection`.
 *
 * Shared builders live in `test/fixtures/sse/subscription-harness.ts` — the suite is
 * split by area and every part needs the same fakes.
 */
import { InternalServerErrorException, Logger, UnauthorizedException } from '@nestjs/common'
import { assertIdentityIsNotBlank } from '../../utils/assert-identity'
import {
  mkRecord,
  mkTransport,
  mkHeartbeat,
  mkOptions,
  mkReq,
  mkRes,
  build
} from '../../../../test/fixtures/sse/subscription-harness'

describe('SseSubscriptionHandler — auth context and registration', () => {
  // A failed authentication throws 401 with the canonical error code.
  it('throws UnauthorizedException when authentication fails', async () => {
    const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue(null) })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeInstanceOf(UnauthorizedException)
  })

  // A blank identity is refused at bootstrap rather than registered: an empty userId
  // indexes every such connection under one key and joins them to the room `user:`,
  // and on a long-lived subscription that is a stream rather than one response.
  it('refuses a connection whose authenticator returns a blank userId', async () => {
    const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue({ userId: '' }) })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeInstanceOf(
      InternalServerErrorException
    )
    expect(transport.registerConnection).not.toHaveBeenCalled()
  })

  // A name with an unpaired surrogate is refused as a blank one is: before the connection is
  // registered, so a refused request leaves nothing in the user or tenant maps.
  it.each([
    [{ userId: 'u-\uD800' }],
    [{ userId: 'u-1', tenantId: 't-\uDC00' }],
    [{ userId: 'u-1', rooms: ['r-\uD800'] }]
  ])('refuses an ill-formed identity or room %j and registers nothing', async (result) => {
    const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue(result) })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeInstanceOf(
      InternalServerErrorException
    )
    expect(transport.registerConnection).not.toHaveBeenCalled()
  })

  // The reason names the operator's fix ("return a real userId …"), so it belongs in the
  // server log and not in the body a client of a misconfigured backend receives. The WebSocket
  // gateway already keeps it in the log only.
  it('answers a blank identity with a generic 500 and logs the reason server-side', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    let reason = ''
    try {
      assertIdentityIsNotBlank({ userId: '' })
    } catch (err) {
      reason = (err as Error).message
    }
    const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue({ userId: '' }) })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const thrown = await handler.handle(mkReq(), mkRes()).catch((err: unknown) => err)
    expect(thrown).toBeInstanceOf(InternalServerErrorException)
    const body = (thrown as InternalServerErrorException).getResponse()
    expect(body).toEqual({ statusCode: 500, message: 'Internal Server Error' })
    expect(JSON.stringify(body)).not.toContain('REALTIME_AUTH_FAILED')
    expect(JSON.stringify(body)).not.toContain('real userId')
    expect(reason).toContain('REALTIME_AUTH_FAILED')
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: `SSE connection refused — responding 500`,
        err: expect.objectContaining({ message: `${reason}` })
      })
    )
    errorSpy.mockRestore()
  })

  // Rooms the authenticator asks for are validated where the identity is: a bad one is a
  // contract violation, so the connection is refused with the generic 500 and never registered.
  it('answers rooms that break the admission rules with a generic 500, registering nothing', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      const transport = mkTransport({
        authenticate: jest.fn().mockResolvedValue({ userId: 'u1', rooms: ['user:u2'] })
      })
      const handler = build(transport, mkHeartbeat(), mkOptions())
      const thrown = await handler.handle(mkReq(), mkRes()).catch((err: unknown) => err)
      expect(thrown).toBeInstanceOf(InternalServerErrorException)
      expect((thrown as InternalServerErrorException).getResponse()).toEqual({
        statusCode: 500,
        message: 'Internal Server Error'
      })
      expect(transport.registerConnection).not.toHaveBeenCalled()
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          err: expect.objectContaining({
            message: expect.stringContaining('reserved prefix "user:"')
          })
        })
      )
    } finally {
      errorSpy.mockRestore()
    }
  })

  // Valid rooms are handed to the transport inside the auth result, unchanged.
  it('hands the rooms of a valid authentication result to registerConnection', async () => {
    const auth = { userId: 'u1', rooms: ['workspace:w1'] }
    const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue(auth) })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(mkReq(), mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ auth: expect.objectContaining({ rooms: ['workspace:w1'] }) })
    )
  })

  // Same for an empty tenant, which is a shared bucket rather than an absent one.
  it('refuses a connection whose authenticator returns a blank tenantId', async () => {
    const transport = mkTransport({
      authenticate: jest.fn().mockResolvedValue({ userId: 'u1', tenantId: '  ' })
    })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeInstanceOf(
      InternalServerErrorException
    )
    expect(transport.registerConnection).not.toHaveBeenCalled()
  })

  // The check runs on the RESOLVED auth: a resolver that returns a blank tenant is
  // what routes the connection, so it is the value that has to carry an identity.
  it('refuses a connection whose tenantResolver returns a blank tenantId', async () => {
    const transport = mkTransport({
      authenticate: jest.fn().mockResolvedValue({ userId: 'u1', tenantId: 't-real' })
    })
    const handler = build(transport, mkHeartbeat(), mkOptions({ tenantResolver: () => '' }))
    await expect(handler.handle(mkReq(), mkRes())).rejects.toBeInstanceOf(
      InternalServerErrorException
    )
    expect(transport.registerConnection).not.toHaveBeenCalled()
  })

  // registerConnection is called with the correct parameters on subscribe.
  it('passes connection parameters to registerConnection', async () => {
    const transport = mkTransport()
    const req = mkReq({ ip: '1.2.3.4', headers: { 'user-agent': 'jest' } })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(req, mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ ip: '1.2.3.4', userAgent: 'jest' })
    )
  })

  // The client address is the one the application's `trust proxy` setting produced, so a forged
  // entry in front of the proxy's own cannot become the address the authenticator and the hooks see.
  it('takes the address from req.ip, not from the first X-Forwarded-For entry', async () => {
    const transport = mkTransport()
    const req = mkReq({
      ip: '203.0.113.9',
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }
    })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(req, mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ ip: '203.0.113.9' })
    )
  })

  // Without a forwarded header the request IP is used.
  it('uses req.ip when X-Forwarded-For is absent', async () => {
    const transport = mkTransport()
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(mkReq({ ip: '9.9.9.9' }), mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ ip: '9.9.9.9' })
    )
  })

  // With no address on any channel the field is empty, the same answer for "none" the family gives.
  it('resolves the IP to an empty string when no channel carries an address', async () => {
    const transport = mkTransport()
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(mkReq(), mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(expect.objectContaining({ ip: '' }))
  })

  // A header text that is not an address never reaches the authenticator or the hooks as `ip`.
  it('never passes a non-address X-Forwarded-For text as the IP', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const handler = build(mkTransport({ authenticate }), mkHeartbeat(), mkOptions())
    const req = mkReq({ headers: { 'x-forwarded-for': "junk'; DROP TABLE x;--" } })
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { ip: string }
    expect(context.ip).toBe('')
  })

  // The authorization header is stripped from the SSE auth context.
  it('strips the authorization header from the SSE context', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate })
    const req = mkReq({ headers: { authorization: 'Bearer secret', 'x-keep': 'yes' } })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as {
      headers: Record<string, string | undefined>
    }
    expect(context.headers['authorization']).toBeUndefined()
    expect(context.headers['x-keep']).toBe('yes')
  })

  // Cookies are parsed and passed in the auth context.
  it('parses cookies into the auth context', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate })
    const req = mkReq({ headers: { cookie: 'token=abc' } })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { cookies: Record<string, string> }
    expect(context.cookies).toEqual({ token: 'abc' })
  })

  // Query parameters are flattened to strings (array values become undefined).
  it('sanitizes query parameters to flat strings', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate })
    const req = mkReq({ query: { ticket: 'abc', multi: ['a', 'b'] } })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { query: Record<string, string | undefined> }
    expect(context.query['ticket']).toBe('abc')
    expect(context.query['multi']).toBeUndefined()
  })

  // The tenantResolver overrides the auth tenantId when provided.
  it('applies tenantResolver to override the auth tenantId', async () => {
    const transport = mkTransport({
      authenticate: jest.fn().mockResolvedValue({ userId: 'u1', tenantId: 'from-auth' }),
      getConnection: jest.fn().mockReturnValue(mkRecord('c1', 'u1'))
    })
    const tenantResolver = jest.fn().mockReturnValue('from-resolver')
    const handler = build(transport, mkHeartbeat(), mkOptions({ tenantResolver }))
    const stream = await handler.handle(mkReq(), mkRes())
    stream.subscribe().unsubscribe()
    expect(tenantResolver).toHaveBeenCalled()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ auth: expect.objectContaining({ tenantId: 'from-resolver' }) })
    )
  })

  // When tenantResolver returns undefined, the auth tenantId is preserved.
  it('preserves auth.tenantId when tenantResolver returns undefined', async () => {
    const transport = mkTransport({
      authenticate: jest.fn().mockResolvedValue({ userId: 'u1', tenantId: 'original' })
    })
    const handler = build(transport, mkHeartbeat(), mkOptions({ tenantResolver: () => undefined }))
    const stream = await handler.handle(mkReq(), mkRes())
    stream.subscribe().unsubscribe()
    expect(transport.registerConnection).toHaveBeenCalledWith(
      expect.objectContaining({ auth: expect.objectContaining({ tenantId: 'original' }) })
    )
  })

  // When there is no tenantId in auth and no resolver, tenantId is absent.
  it('omits tenantId when auth has none and tenantResolver is absent', async () => {
    const transport = mkTransport({
      authenticate: jest.fn().mockResolvedValue({ userId: 'u1' }),
      getConnection: jest.fn().mockReturnValue(mkRecord('c1', 'u1'))
    })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    const stream = await handler.handle(mkReq(), mkRes())
    stream.subscribe().unsubscribe()
    const call = (transport.registerConnection as jest.Mock).mock.calls[0]?.[0] as {
      auth: { tenantId?: string }
    }
    expect(call.auth.tenantId).toBeUndefined()
  })

  // Multi-valued headers are collapsed (array values yield undefined for single-value fields).
  it('ignores array-valued single headers (cookie, user-agent)', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate, emitConnectionEvent: false })
    const req = mkReq({
      headers: {
        cookie: ['a=1', 'b=2'],
        'user-agent': ['ua1', 'ua2']
      }
    })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as {
      cookies: Record<string, string>
      userAgent: string | undefined
    }
    // Array cookie is ignored by singleHeader → parseCookieHeader receives ''
    expect(context.cookies).toEqual({})
    expect(context.userAgent).toBeUndefined()
  })

  // The peer address is the socket's own, so neither X-Forwarded-For nor req.ip can change it.
  it('exposes the socket peer as remoteAddress, whatever X-Forwarded-For and req.ip say', async () => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const handler = build(mkTransport({ authenticate }), mkHeartbeat(), mkOptions())
    const req = mkReq({
      headers: { 'x-forwarded-for': '6.6.6.6' },
      ip: '7.7.7.7',
      socket: { remoteAddress: '10.0.0.5' }
    })
    await handler.handle(req, mkRes())
    expect(authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ remoteAddress: '10.0.0.5', ip: '7.7.7.7' })
    )
  })

  // A request whose framework exposes no socket, or a socket with no address, has no peer to report.
  it.each([
    ['no socket', undefined],
    ['a socket without an address', {}]
  ])('leaves remoteAddress undefined for %s', async (_label, socket) => {
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const handler = build(mkTransport({ authenticate }), mkHeartbeat(), mkOptions())
    await handler.handle(mkReq({ socket }), mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { remoteAddress?: string }
    expect(context.remoteAddress).toBeUndefined()
  })

  it('joins array-valued headers with a comma separator in the auth context', async () => {
    // Kills StringLiteral mutation that changes join(',') to join('').
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate })
    const req = mkReq({ headers: { 'x-multi': ['part-a', 'part-b'] as unknown as string } })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(req, mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { headers: Record<string, string> }
    expect(context.headers['x-multi']).toBe('part-a,part-b')
  })

  it('sets transport to "sse" in the auth context passed to authenticate', async () => {
    // Kills StringLiteral mutation that blanks out the transport field.
    const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
    const transport = mkTransport({ authenticate })
    const handler = build(transport, mkHeartbeat(), mkOptions())
    await handler.handle(mkReq(), mkRes())
    const context = authenticate.mock.calls[0]?.[0] as { transport: string }
    expect(context.transport).toBe('sse')
  })

  // Kills L75 StringLiteral mutation ('' → "Stryker was here!").
  // When no cookie header is present singleHeader(undefined) returns undefined and
  // the ?? operator must fall back to '' — not the Stryker sentinel.
  // parseCookieHeader("Stryker was here!") and parseCookieHeader('') both yield {}
  // so the cookies field alone cannot distinguish them; we spy on the module export
  // to observe the exact argument the handler passes.
  it('calls parseCookieHeader with empty string when no cookie header is present', async () => {
    const cookieMod = require('../../utils/parse-cookie-header') as {
      parseCookieHeader: (cookieHeader: string) => Record<string, string>
    }
    const spy = jest.spyOn(cookieMod, 'parseCookieHeader')
    try {
      const authenticate = jest.fn().mockResolvedValue({ userId: 'u1' })
      const transport = mkTransport({ authenticate, emitConnectionEvent: false })
      const req = mkReq({ headers: {} }) // no cookie header — singleHeader returns undefined
      const handler = build(transport, mkHeartbeat(), mkOptions())
      await handler.handle(req, mkRes())
      expect(spy).toHaveBeenCalledWith('')
    } finally {
      spy.mockRestore()
    }
  })
})
