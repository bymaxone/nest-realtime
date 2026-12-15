/**
 * @fileoverview The errors an admin call throws when the request is refused.
 * @layer utils
 *
 * Each is Nest's `HttpException`, so a controller that lets it escape answers with its status. A
 * `400` or `409` body carries the code and the name of the field; a `503` body is Nest's generic
 * one, with the code and the cause on the instance. No message and no detail holds a value the
 * caller sent or the library holds.
 */
import { HttpException } from '@nestjs/common'
import { REALTIME_ERROR_CODES, unavailableError } from '@bymax-one/nest-realtime/internal'
import type { RealtimeErrorCode } from '@bymax-one/nest-realtime/internal'

/** A refused admin request. */
export type AdminError = HttpException & { readonly code: RealtimeErrorCode }

/** Builds the exception whose response body is `{ statusCode, code, message, details }`. */
function refused(
  statusCode: number,
  code: RealtimeErrorCode,
  what: string,
  details: Readonly<Record<string, string | number>>
): AdminError {
  const body = { statusCode, code, message: `${code}: ${what}`, details }
  return Object.assign(new HttpException(body, statusCode), { code })
}

/**
 * A parameter whose shape or content is not accepted: 400.
 *
 * @param field - The parameter.
 * @param rule - What it has to be.
 */
export function invalidRequest(field: string, rule: string): AdminError {
  return refused(400, REALTIME_ERROR_CODES.ADMIN_INVALID_REQUEST, `\`${field}\` ${rule}`, {
    field
  })
}

/**
 * A numeric ceiling that was passed: 400, with the ceiling in the details.
 *
 * @param field - The parameter.
 * @param max - The largest value accepted.
 */
export function limitExceeded(field: string, max: number): AdminError {
  return refused(400, REALTIME_ERROR_CODES.ADMIN_LIMIT_EXCEEDED, `\`${field}\` is above ${max}`, {
    field,
    max
  })
}

/** A broadcast while `testEmit.isBroadcastAllowed` is not set: 409. */
export function broadcastNotAllowed(): AdminError {
  return refused(
    409,
    REALTIME_ERROR_CODES.ADMIN_NOT_CONFIGURED,
    '`testEmit.isBroadcastAllowed` is not set',
    { field: 'target' }
  )
}

/** An action while the application provides no audit sink: 503. */
export function auditUnavailable(): Error {
  return unavailableError(
    REALTIME_ERROR_CODES.ADMIN_AUDIT_UNAVAILABLE,
    'RealtimeTestEmitService',
    'no audit sink is provided',
    undefined
  )
}

/**
 * The audit sink did not take the record that precedes an action, so the action did not happen: 503.
 *
 * @param cause - What the sink threw, or the timeout.
 */
export function auditFailed(cause: unknown): Error {
  return unavailableError(
    REALTIME_ERROR_CODES.ADMIN_AUDIT_FAILED,
    'RealtimeTestEmitService',
    'the audit record could not be written',
    cause
  )
}
