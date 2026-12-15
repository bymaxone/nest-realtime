/**
 * @fileoverview The WebSocket transport's reporting emit answers whether the server carries events elsewhere.
 * @layer transport
 */
import 'reflect-metadata'
import { RoomRegistry } from '../../../server/services/room-registry.service'
import * as adapter from './realtime-io-adapter'
import { WebSocketTransport } from './websocket.transport'

/** A transport with only what an emit uses: no server yet. */
function transport(): WebSocketTransport {
  return new WebSocketTransport(
    { all: () => [] } as never,
    new RoomRegistry(),
    {} as never,
    {},
    {} as never
  )
}

describe('WebSocketTransport.emitReporting', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Scenario: a namespace of a server, with and without the Redis adapter. Expected: the answer is the adapter's
  // presence, asked of the server that owns the namespace.
  it.each([true, false])('answers %s as the server has the adapter or not', async (installed) => {
    const root = {}
    const has = jest.spyOn(adapter, 'hasRedisAdapter').mockReturnValue(installed)
    const emit = jest.fn()
    const subject = transport()
    subject.setServer({ server: root, emit } as never)

    await expect(subject.emitReporting({ kind: 'all' }, 'e', 1)).resolves.toBe(installed)

    expect(emit).toHaveBeenCalledWith('e', 1)
    expect(has).toHaveBeenCalledWith(root)
  })

  // Scenario: no server is attached yet. Expected: `false`, with nothing sent.
  it('answers false before a server is attached', async () => {
    await expect(transport().emitReporting({ kind: 'all' }, 'e', 1)).resolves.toBe(false)
  })
})
