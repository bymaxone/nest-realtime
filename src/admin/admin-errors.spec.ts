/**
 * @fileoverview Unit tests for the refusals of an admin request.
 * @layer utils
 */
import {
  auditFailed,
  auditUnavailable,
  broadcastNotAllowed,
  invalidRequest,
  limitExceeded
} from './admin-errors'

describe('admin errors', () => {
  // A controller that lets the error escape answers with the status and a body naming only the field.
  it.each([
    [
      invalidRequest('userId', 'must be text'),
      400,
      'REALTIME_ADMIN_INVALID_REQUEST',
      { field: 'userId' }
    ],
    [
      limitExceeded('limit', 200),
      400,
      'REALTIME_ADMIN_LIMIT_EXCEEDED',
      { field: 'limit', max: 200 }
    ]
  ])('carries status, code and field (%#)', (error, status, code, details) => {
    expect(error.getStatus()).toBe(status)
    expect(error.code).toBe(code)
    expect(error.getResponse()).toEqual({
      statusCode: status,
      code,
      message: expect.stringContaining(`${code}: \`${details.field}\``),
      details
    })
  })

  // A broadcast that is not allowed is a 409 that names the option and the field, and nothing else.
  it('names the option and the field of a broadcast that is not allowed', () => {
    const error = broadcastNotAllowed()
    expect(error.getStatus()).toBe(409)
    expect(error.code).toBe('REALTIME_ADMIN_NOT_CONFIGURED')
    expect(error.getResponse()).toStrictEqual({
      statusCode: 409,
      code: 'REALTIME_ADMIN_NOT_CONFIGURED',
      message: 'REALTIME_ADMIN_NOT_CONFIGURED: `testEmit.isBroadcastAllowed` is not set',
      details: { field: 'target' }
    })
  })

  // A 503 carries the service that raised it and what is missing, and keeps the cause on the instance.
  it.each([
    [
      auditUnavailable(),
      'REALTIME_ADMIN_AUDIT_UNAVAILABLE',
      '[RealtimeTestEmitService] REALTIME_ADMIN_AUDIT_UNAVAILABLE: no audit sink is provided'
    ],
    [
      auditFailed(new Error('sink down')),
      'REALTIME_ADMIN_AUDIT_FAILED',
      '[RealtimeTestEmitService] REALTIME_ADMIN_AUDIT_FAILED: the audit record could not be written'
    ]
  ])('words an unavailable action (%#)', (error, code, message) => {
    expect(error).toMatchObject({ code, message })
  })
})
