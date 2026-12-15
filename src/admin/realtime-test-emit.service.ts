/**
 * @fileoverview Sending a test event, audited.
 * @layer application
 *
 * The order of the checks is part of the contract: a call that cannot be recorded, a broadcast that
 * is not allowed and a call with no usable actor or event name are refused with nothing written;
 * every other refusal writes one `failed` record; and nothing is sent before `requested` is written.
 */
import { Inject, Injectable } from '@nestjs/common'
import { REALTIME_ERROR_CODES, readHostKey } from '@bymax-one/nest-realtime/internal'
import type { EmitAim } from '@bymax-one/nest-realtime/internal'
import { broadcastNotAllowed } from './admin-errors'
import { REALTIME_ADMIN_OPTIONS_TOKEN } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'
import { RealtimeReads } from './admin-reads'
import type { PlatformTestEmitParams, TestEmitParams, TestEmitResult } from './admin.interface'
import { identifier, parameters } from './request-validation'
import { TestEmitSender } from './test-emit-sender'
import type { AuditDraft } from './test-emit-sender'
import {
  auditActor,
  auditTarget,
  payloadWithin,
  platformAim,
  serializePayload,
  targetKind,
  tenantAim,
  testEventName
} from './test-emit-validation'
import type { TestPayload } from './test-emit-validation'

/** Reads one parameter of a call. */
type Read = (key: string) => unknown

/** Where a call is aimed, read from its parameters and noted in its draft. */
type Aimed = (read: Read, target: unknown, draft: AuditDraft) => EmitAim

/** Every code the library raises. */
const LIBRARY_CODES: ReadonlySet<unknown> = new Set(Object.values(REALTIME_ERROR_CODES))

/** The library's code on a failure, or `undefined`: no other text of an error reaches the audit. */
function libraryCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = readHostKey(error, 'code')
  return LIBRARY_CODES.has(code) ? (code as string) : undefined
}

/** The aim of a tenant-scoped call. */
const forTenant: Aimed = (read, target, draft) => {
  const tenantId = identifier(read('tenantId'), 'tenantId')
  draft.tenantId = tenantId
  return tenantAim(target, tenantId)
}

/** The aim of a platform call. */
const forPlatform: Aimed = (_read, target) => platformAim(target)

/**
 * Sends a test event to connected clients, recording who asked. The application provides the audit
 * sink under `REALTIME_ADMIN_AUDIT`; without it, every call is refused.
 */
@Injectable()
export class RealtimeTestEmitService {
  constructor(
    @Inject(RealtimeReads) private readonly reads: RealtimeReads,
    @Inject(TestEmitSender) private readonly sender: TestEmitSender,
    @Inject(REALTIME_ADMIN_OPTIONS_TOKEN) private readonly adminOptions: ResolvedAdminOptions
  ) {}

  /**
   * Send a test event inside one tenant. A `user` target reaches that user's live connections of
   * the tenant only, with no replay and no offline queue.
   *
   * @param params - `tenantId` and `actor` come from the authenticated principal.
   * @returns `localConnections` is not a delivery receipt.
   * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST` or `REALTIME_ADMIN_LIMIT_EXCEEDED`.
   * @throws ServiceUnavailableException `REALTIME_ADMIN_AUDIT_UNAVAILABLE` or
   *   `REALTIME_ADMIN_AUDIT_FAILED`. A failure of the transport is rethrown as it is.
   */
  emit(params: TestEmitParams): Promise<TestEmitResult> {
    return this.run(params, forTenant, false)
  }

  /**
   * Send a test event anywhere, for the platform's own operators. A broadcast also needs
   * `testEmit.isBroadcastAllowed` and `isConfirmed: true`.
   *
   * @param params - `actor` comes from the authenticated principal.
   * @returns `localConnections` is not a delivery receipt.
   * @throws HttpException `REALTIME_ADMIN_INVALID_REQUEST`, `REALTIME_ADMIN_LIMIT_EXCEEDED` or
   *   `REALTIME_ADMIN_NOT_CONFIGURED`.
   * @throws ServiceUnavailableException `REALTIME_ADMIN_AUDIT_UNAVAILABLE` or
   *   `REALTIME_ADMIN_AUDIT_FAILED`. A failure of the transport is rethrown as it is.
   */
  emitPlatform(params: PlatformTestEmitParams): Promise<TestEmitResult> {
    return this.run(params, forPlatform, true)
  }

  private async run(params: unknown, aimed: Aimed, canBroadcast: boolean) {
    this.sender.requireSink()
    const read = parameters(params)
    const target = read('target')
    if (canBroadcast && targetKind(target) === 'all') {
      if (!this.adminOptions.testEmit.isBroadcastAllowed) throw broadcastNotAllowed()
    }
    const draft: AuditDraft = {
      actor: auditActor(read('actor')),
      event: testEventName(read('event')),
      target: null,
      payloadBytes: null
    }
    const { aim, payload } = await this.accept(read, () => aimed(read, target, draft), draft)
    await this.sender.recordRequested(draft)
    return this.deliver(aim, payload, draft)
  }

  /** The rest of the parameters; a refusal is recorded before it is thrown. */
  private async accept(read: Read, aim: () => EmitAim, draft: AuditDraft) {
    try {
      const accepted = aim()
      draft.target = auditTarget(accepted)
      const serialized = serializePayload(read('payload'))
      draft.payloadBytes = serialized.bytes
      const payload = payloadWithin(serialized, this.adminOptions.testEmit.maxPayloadBytes)
      return { aim: accepted, payload }
    } catch (error) {
      await this.sender.recordOutcome('failed', draft, libraryCode(error))
      throw error
    }
  }

  /** The send, and the record of what came of it. */
  private async deliver(
    aim: EmitAim,
    payload: TestPayload,
    draft: AuditDraft
  ): Promise<TestEmitResult> {
    let result: TestEmitResult
    try {
      const localConnections = this.connectionsAt(aim)
      draft.localConnections = localConnections
      const at = new Date().toISOString()
      const isPublishedToCluster = await this.sender.send(aim, draft.event, payload.data)
      result = {
        scope: 'instance',
        localConnections,
        isPublishedToCluster,
        payloadBytes: payload.bytes,
        at
      }
    } catch (error) {
      await this.sender.recordOutcome('failed', draft, libraryCode(error))
      throw error
    }
    await this.sender.recordOutcome('succeeded', draft)
    return result
  }

  /** Connections of this instance the aim covers. */
  private connectionsAt(aim: EmitAim): number {
    switch (aim.kind) {
      case 'user':
        return this.reads.connectionsOfUser(aim.userId).length
      case 'tenant-user':
        return this.reads
          .connectionsOfUser(aim.userId)
          .filter((held) => held.tenantId === aim.tenantId).length
      case 'tenant':
        return this.reads.countByTenant(aim.tenantId)
      case 'room':
        return this.reads.roomSize(aim.roomId)
      case 'all':
        return this.reads.countConnections()
    }
  }
}
