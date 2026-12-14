/**
 * @fileoverview The errors an admin call rejects with when the request is refused.
 * @layer utils
 *
 * Each is Nest's `HttpException`, so a controller that lets it escape answers with its status and a
 * body that carries the code. No message and no detail holds a value the caller sent or the library
 * holds: only the name of the field.
 */
import { HttpException } from '@nestjs/common'
import { REALTIME_ERROR_CODES } from '@bymax-one/nest-realtime/internal'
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

/**
 * A target that holds something of another tenant: 403.
 *
 * @param field - The parameter that names the target.
 */
export function outOfScope(field: string): AdminError {
  return refused(
    403,
    REALTIME_ERROR_CODES.ADMIN_TARGET_OUT_OF_SCOPE,
    `\`${field}\` is outside the tenant of the request`,
    { field }
  )
}
