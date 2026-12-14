/**
 * @fileoverview Unit tests for the refusals of an admin request.
 * @layer utils
 */
import { invalidRequest, limitExceeded, outOfScope } from './admin-errors'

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
    ],
    [outOfScope('roomId'), 403, 'REALTIME_ADMIN_TARGET_OUT_OF_SCOPE', { field: 'roomId' }]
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
})
