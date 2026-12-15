/**
 * @fileoverview Unit tests for RealtimePubSubSubscriber.
 * @layer infrastructure
 */
import { Logger } from '@nestjs/common'
import type { RealtimePubSubMessage } from '../interfaces/realtime-pubsub.interface'
import { sseTransportFake } from '../../../test/support/partial-fakes'
import { RealtimePubSubSubscriber } from './realtime-pubsub-subscriber'

type Handler = (msg: RealtimePubSubMessage) => void

function buildPubSub() {
  let capturedHandler: Handler | null = null
  const unsubscribe = jest.fn().mockResolvedValue(undefined)
  const subscribe = jest.fn().mockImplementation(async (h: Handler) => {
    capturedHandler = h
    return unsubscribe
  })
  const publish = jest.fn().mockResolvedValue(undefined)
  return {
    pubsub: { subscribe, publish },
    unsubscribe,
    getHandler: () => capturedHandler
  }
}

function buildSse() {
  return sseTransportFake({
    emitToUserLocal: jest.fn(),
    emitToTenantLocal: jest.fn(),
    emitToTenantUserLocal: jest.fn(),
    emitToRoomLocal: jest.fn(),
    broadcastLocal: jest.fn(),
    disconnectLocal: jest.fn().mockResolvedValue(undefined)
  })
}

function build(instanceId = 'inst-1') {
  const { pubsub, unsubscribe, getHandler } = buildPubSub()
  const sse = buildSse()
  const subscriber = new RealtimePubSubSubscriber(pubsub as never, instanceId, sse)
  return { subscriber, pubsub, unsubscribe, getHandler, sse }
}

describe('RealtimePubSubSubscriber', () => {
  // onModuleInit subscribes to the bus so the subscriber handles messages.
  it('subscribes to the bus on init', async () => {
    const { subscriber, pubsub } = build()
    await subscriber.onModuleInit()
    expect(pubsub.subscribe).toHaveBeenCalledTimes(1)
  })

  // onApplicationShutdown calls the unsubscribe handle returned by subscribe.
  it('calls unsubscribe on shutdown', async () => {
    const { subscriber, unsubscribe } = build()
    await subscriber.onModuleInit()
    await subscriber.onApplicationShutdown()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  // A second shutdown call is a no-op — unsubscribe is called exactly once.
  it('shutdown is idempotent', async () => {
    const { subscriber, unsubscribe } = build()
    await subscriber.onModuleInit()
    await subscriber.onApplicationShutdown()
    await subscriber.onApplicationShutdown()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  // Messages from this instance are dropped to prevent echo.
  it('drops messages where origin === instanceId', async () => {
    const { subscriber, getHandler, sse } = build('self')
    await subscriber.onModuleInit()
    getHandler()!({ op: 'broadcast', args: { event: 'x', data: {}, id: '1' }, origin: 'self' })
    expect(sse.broadcastLocal).not.toHaveBeenCalled()
  })

  // Remote emitToUser is dispatched to sse.emitToUserLocal.
  it('dispatches remote emitToUser to emitToUserLocal', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'emitToUser',
      args: { userId: 'u1', event: 'foo', data: { x: 1 }, id: 'id-1' },
      origin: 'remote'
    })
    expect(sse.emitToUserLocal).toHaveBeenCalledWith('u1', 'foo', { x: 1 }, 'id-1')
  })

  // Remote emitToTenant is dispatched to sse.emitToTenantLocal.
  it('dispatches remote emitToTenant to emitToTenantLocal', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'emitToTenant',
      args: { tenantId: 't1', event: 'foo', data: {}, id: 'id-2' },
      origin: 'remote'
    })
    expect(sse.emitToTenantLocal).toHaveBeenCalledWith('t1', 'foo', {}, 'id-2')
  })

  // Scenario: a tenant-user emit from another instance. Expected: it is delivered to that pair here, live, and
  // through no path that reaches every connection of the user.
  it('dispatches remote emitToTenantUser to emitToTenantUserLocal only', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'emitToTenantUser',
      args: { tenantId: 't1', userId: 'u1', event: 'foo', data: {}, id: 'id-3' },
      origin: 'remote'
    })
    expect(sse.emitToTenantUserLocal).toHaveBeenCalledWith('t1', 'u1', 'foo', {}, 'id-3')
    expect(sse.emitToUserLocal).not.toHaveBeenCalled()
  })

  // Remote emitToRoom is dispatched to sse.emitToRoomLocal.
  it('dispatches remote emitToRoom to emitToRoomLocal', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'emitToRoom',
      args: { roomId: 'room:a', event: 'foo', data: {}, id: 'id-3' },
      origin: 'remote'
    })
    expect(sse.emitToRoomLocal).toHaveBeenCalledWith('room:a', 'foo', {}, 'id-3')
  })

  // Remote broadcast is dispatched to sse.broadcastLocal.
  it('dispatches remote broadcast to broadcastLocal', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'broadcast',
      args: { event: 'foo', data: {}, id: 'id-4' },
      origin: 'remote'
    })
    expect(sse.broadcastLocal).toHaveBeenCalledWith('foo', {}, 'id-4')
  })

  // Remote disconnect is dispatched to sse.disconnectLocal with the reason.
  it('dispatches remote disconnect to disconnectLocal', async () => {
    const { subscriber, getHandler, sse } = build()
    await subscriber.onModuleInit()
    getHandler()!({
      op: 'disconnect',
      args: { connectionId: 'c1', reason: 'revoked' },
      origin: 'remote'
    })
    await Promise.resolve()
    expect(sse.disconnectLocal).toHaveBeenCalledWith('c1', 'revoked')
  })

  // A remote disconnect that fails is logged: the dispatch must not leave a rejected promise behind.
  it('logs a remote disconnect that rejects without an unhandled rejection', async () => {
    const { subscriber, getHandler, sse } = build()
    ;(sse.disconnectLocal as jest.Mock).mockRejectedValueOnce(new Error('close boom'))
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await subscriber.onModuleInit()
      getHandler()!({ op: 'disconnect', args: { connectionId: 'c1' }, origin: 'remote' })
      await new Promise((resolve) => setImmediate(resolve))
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_DISCONNECT_FAILED',
          connectionId: 'c1',
          message: 'Remote disconnect failed',
          err: expect.objectContaining({ message: 'close boom' })
        })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  // An unknown op is logged and does not throw.
  it('logs and swallows an unknown op', async () => {
    const { subscriber, getHandler } = build()
    await subscriber.onModuleInit()
    expect(() =>
      getHandler()!({ op: 'unknown' as never, args: {}, origin: 'remote' })
    ).not.toThrow()
  })

  // A throwing SSE method is logged and does not propagate.
  it('swallows a throwing SSE dispatch', async () => {
    const { subscriber, getHandler, sse } = build()
    ;(sse.broadcastLocal as jest.Mock).mockImplementation(() => {
      throw new Error('boom')
    })
    await subscriber.onModuleInit()
    expect(() =>
      getHandler()!({ op: 'broadcast', args: { event: 'x', data: {}, id: '1' }, origin: 'remote' })
    ).not.toThrow()
  })

  // A bus that refuses the subscription fails the boot: an instance that cannot hear the others
  // would miss every revocation, so the refusal reaches the application's startup unchanged.
  it('fails the boot with the bus error when subscribe rejects', async () => {
    const { pubsub } = buildPubSub()
    const failure = new Error('redis refused')
    pubsub.subscribe.mockRejectedValueOnce(failure)
    const sse = buildSse()
    const subscriber = new RealtimePubSubSubscriber(pubsub as never, 'inst-1', sse)
    await expect(subscriber.onModuleInit()).rejects.toBe(failure)
  })

  // A failing unsubscribe on shutdown is swallowed.
  it('swallows an unsubscribe failure on shutdown', async () => {
    const { subscriber, unsubscribe } = build()
    await subscriber.onModuleInit()
    unsubscribe.mockRejectedValueOnce(new Error('network error'))
    await expect(subscriber.onApplicationShutdown()).resolves.toBeUndefined()
  })

  // The unsubscribe-failure warn message includes the error text so operators can diagnose it.
  it('logs the error message when unsubscribe fails on shutdown', async () => {
    const { subscriber, unsubscribe } = build()
    await subscriber.onModuleInit()
    unsubscribe.mockRejectedValueOnce(new Error('network error'))
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await subscriber.onApplicationShutdown()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Pub/sub unsubscribe failed',
          err: expect.objectContaining({ message: expect.stringContaining('network error') })
        })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  // A throwing SSE dispatch is reported by the class of the error, never by its message: the
  // message can echo what a producer on the channel wrote.
  it('names the class of the error when SSE dispatch throws, and not its message', async () => {
    const { subscriber, getHandler, sse } = build()
    ;(sse.broadcastLocal as jest.Mock).mockImplementation(() => {
      throw new RangeError('dispatch-boom')
    })
    await subscriber.onModuleInit()
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      getHandler()!({ op: 'broadcast', args: { event: 'x', data: {}, id: '1' }, origin: 'remote' })
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('(last: RangeError)') })
      )
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('dispatch-boom') })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  // An unrecognised op is counted, and its value is never written: it is the producer's text.
  it('counts an unrecognised op without writing its value', async () => {
    const { subscriber, getHandler } = build()
    await subscriber.onModuleInit()
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      getHandler()!({ op: 'badOp' as never, args: {}, origin: 'remote' })
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('(last: unknown op)') })
      )
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('badOp') })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })
})
