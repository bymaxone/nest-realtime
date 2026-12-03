/**
 * @fileoverview Behaviour specs for four coded log events whose emit was asserted only by message text.
 * @layer infrastructure
 *
 * Each case drives the real path that logs the event and captures the line from the logger. The
 * assertion is on the `event` code and its key fields, which is what an operator's alert keys on. A
 * rewritten message passes a message-only assertion; a changed or dropped code does not pass this one.
 */
import { Logger } from '@nestjs/common'
import {
  build,
  mkHeartbeat,
  mkOptions,
  mkReq,
  mkRes,
  mkTransport
} from '../../test/fixtures/sse/subscription-harness'
import { sseTransportFake } from '../../test/support/partial-fakes'
import { BymaxRealtimeModule } from './realtime.module'
import { OfflineQueueDeliveryService } from './offline-queue/offline-queue-delivery.service'
import { RealtimePubSubSubscriber } from './pubsub/realtime-pubsub-subscriber'

const authenticator = { authenticate: async () => null }

describe('coded log events: the emit is asserted by its code', () => {
  afterEach(() => jest.restoreAllMocks())

  describe('REALTIME_HANDSHAKE_FAILED (SSE)', () => {
    // An authenticator that throws a plain error answers a generic 500 and logs the cause under the code.
    it('is logged, with the cause, when the authenticator throws', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      const authenticate = jest.fn(async () => {
        throw new Error('authenticator down')
      })
      const handler = build(mkTransport({ authenticate }), mkHeartbeat(), mkOptions())

      await expect(handler.handle(mkReq(), mkRes())).rejects.toThrow()

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_HANDSHAKE_FAILED',
          message: 'SSE authentication failed — responding 500',
          err: expect.objectContaining({ message: 'authenticator down' })
        })
      )
    })

    // A blank identity is the consumer's configuration, not a refusal: a generic 500, with the reason in the log.
    it('is logged, with the cause, when the authenticator returns a blank userId', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      const transport = mkTransport({ authenticate: jest.fn().mockResolvedValue({ userId: '' }) })
      const handler = build(transport, mkHeartbeat(), mkOptions())

      await expect(handler.handle(mkReq(), mkRes())).rejects.toThrow()

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_HANDSHAKE_FAILED',
          message: 'SSE connection refused — responding 500',
          err: expect.any(Error)
        })
      )
    })

    // The registration path (`serverError`) is a second emit site for the same code.
    it('is logged, with the cause, when taking the place again fails', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
      const transport = mkTransport({
        admit: () => ({
          release: jest.fn(),
          renew: () => {
            throw new Error('broken')
          }
        })
      })
      const handler = build(transport, mkHeartbeat(), mkOptions())
      const res = mkRes()
      const req = mkReq()
      await handler.authenticateBeforeCommit(req, res)
      const stream = await handler.handle(req, res)

      await new Promise<unknown>((resolve) =>
        stream.subscribe({ error: resolve, complete: () => resolve(undefined) })
      )

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_HANDSHAKE_FAILED',
          message: 'SSE registration refused — responding 500',
          err: expect.objectContaining({ message: 'broken' })
        })
      )
    })
  })

  describe('REALTIME_PUBSUB_NOT_PROVIDED', () => {
    const warnIn = (nodeEnv: string): jest.SpyInstance => {
      const original = process.env['NODE_ENV']
      process.env['NODE_ENV'] = nodeEnv
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      try {
        BymaxRealtimeModule.forRoot({ transport: 'sse', authenticator })
      } finally {
        if (original === undefined) delete process.env['NODE_ENV']
        else process.env['NODE_ENV'] = original
      }
      return warn
    }

    // Production without a bus is single-instance only, and says so under the code.
    it('is logged when the module is built for production without a pub/sub', () => {
      expect(warnIn('production')).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_PUBSUB_NOT_PROVIDED',
          message: expect.stringContaining('single-instance')
        })
      )
    })

    // Outside production the missing bus is the documented default, so nothing is logged.
    it('is not logged outside production', () => {
      expect(warnIn('development')).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'REALTIME_PUBSUB_NOT_PROVIDED' })
      )
    })
  })

  describe('REALTIME_OFFLINE_QUEUE_ACK_FAILED', () => {
    // A failed acknowledge is swallowed, so the line is the only trace that events will be redelivered.
    it('is logged, with the cause, when the storage rejects the acknowledge', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const storage = {
        retrieveSince: jest.fn(),
        append: jest.fn(),
        acknowledge: jest.fn().mockRejectedValue(new Error('redis down'))
      }
      const service = new OfflineQueueDeliveryService(storage)

      await expect(
        service.acknowledge('u1', [{ id: '1-0', event: 'e', data: {}, emittedAt: new Date() }])
      ).resolves.toBeUndefined()

      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_OFFLINE_QUEUE_ACK_FAILED',
          message: 'Offline queue acknowledge failed',
          err: expect.objectContaining({ message: 'redis down' })
        })
      )
    })
  })

  describe('REALTIME_PUBSUB_UNSUBSCRIBE_FAILED', () => {
    // Shutdown must finish when the bus cannot be unsubscribed; the failure is logged under the code.
    it('is logged, with the cause, when the unsubscribe rejects at shutdown', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const pubsub = {
        publish: jest.fn(),
        subscribe: jest.fn().mockResolvedValue(jest.fn().mockRejectedValue(new Error('bus gone')))
      }
      const subscriber = new RealtimePubSubSubscriber(
        pubsub as never,
        'inst-1',
        sseTransportFake({})
      )
      await subscriber.onModuleInit()

      await expect(subscriber.onApplicationShutdown()).resolves.toBeUndefined()

      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'REALTIME_PUBSUB_UNSUBSCRIBE_FAILED',
          message: 'Pub/sub unsubscribe failed',
          err: expect.objectContaining({ message: 'bus gone' })
        })
      )
    })
  })
})
