/**
 * @fileoverview Hands partial stand-ins for the Express and SSE types to code that is typed to take them, for specs.
 * @layer test
 */
import type { Request, Response } from 'express'
import type { HeartbeatService } from '../../src/server/transports/sse/heartbeat.service'
import type { SseTransport } from '../../src/server/transports/sse/sse.transport'

/*
 * Each factory holds the one assertion for its type. A spec names only the members the code under
 * test reads; the real type has far more, and a literal that listed them all would bury what the
 * case is about. `members` is an `object` on purpose: a literal is not checked against the
 * member signatures, which is the point of a partial fake, but a string or a number is refused.
 */

/** A partial Express request: only what the handler under test reads. */
export function requestFake(members: object = {}): Request {
  return members as Request
}

/** A partial Express response: only what the handler under test writes. */
export function responseFake(members: object = {}): Response {
  return members as Response
}

/** A partial `SseTransport`: only the members the code under test calls. */
export function sseTransportFake(members: object = {}): SseTransport {
  return members as SseTransport
}

/** A partial `HeartbeatService`: only the members the code under test calls. */
export function heartbeatFake(members: object = {}): HeartbeatService {
  return members as HeartbeatService
}
