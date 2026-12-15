/**
 * @fileoverview The one place the admin subpath sends anything: the test event and its audit records.
 * @layer infrastructure
 *
 * `check:admin-readonly` allows the transport and the audit sink here and nowhere else. The sink is
 * the application's and is provided under `REALTIME_ADMIN_AUDIT`.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  REALTIME_OPTIONS_TOKEN,
  REALTIME_TRANSPORT_TOKEN,
  callHostMethod,
  hostMethod,
  logEvent,
  runHook
} from '@bymax-one/nest-realtime/internal'
import type {
  BymaxRealtimeModuleOptions,
  EmitAim,
  IReportingTransport
} from '@bymax-one/nest-realtime/internal'
import { auditFailed, auditUnavailable } from './admin-errors'
import { REALTIME_ADMIN_AUDIT } from './admin-options'
import type { AdminActor, AdminAuditEntry, AdminAuditTarget } from './admin.interface'

/** What is known of one call, filled in as its parts are accepted. */
export interface AuditDraft {
  readonly actor: AdminActor
  readonly event: string
  target: AdminAuditTarget | null
  tenantId?: string
  payloadBytes: number | null
  localConnections?: number
}

/** A record of its own for each write, so a sink that changes one changes no later one. */
function entry(
  outcome: AdminAuditEntry['outcome'],
  draft: AuditDraft,
  code: string | undefined
): AdminAuditEntry {
  const { actor, target, tenantId, localConnections } = draft
  return {
    action: 'realtime.test.emit',
    actor: { ...actor },
    target: target === null ? null : { ...target },
    outcome,
    at: new Date().toISOString(),
    details: {
      event: draft.event,
      payloadBytes: draft.payloadBytes,
      ...(tenantId === undefined ? {} : { tenantId }),
      ...(localConnections === undefined ? {} : { localConnections }),
      ...(code === undefined ? {} : { code })
    }
  }
}

/** Sends a test event and records it in the application's audit sink. */
@Injectable()
export class TestEmitSender {
  private readonly logger = new Logger('BymaxRealtimeAdminModule')

  constructor(
    @Inject(REALTIME_TRANSPORT_TOKEN) private readonly transport: IReportingTransport,
    @Inject(REALTIME_OPTIONS_TOKEN) private readonly options: BymaxRealtimeModuleOptions,
    @Optional() @Inject(REALTIME_ADMIN_AUDIT) private readonly sink?: object
  ) {}

  /**
   * Refuse when there is nowhere to record the call.
   *
   * @throws ServiceUnavailableException `REALTIME_ADMIN_AUDIT_UNAVAILABLE`.
   */
  requireSink(): void {
    if (hostMethod(this.sink, 'record') === undefined) throw auditUnavailable()
  }

  /**
   * Write the record that precedes the send.
   *
   * @throws ServiceUnavailableException `REALTIME_ADMIN_AUDIT_FAILED` when the sink throws or does
   *   not answer within `hookTimeoutMs`.
   */
  async recordRequested(draft: AuditDraft): Promise<void> {
    const failure = await this.write(entry('requested', draft, undefined))
    if (failure !== undefined) throw auditFailed(failure.error)
  }

  /**
   * Write the record of what came of the call. A failure to write it is logged and changes nothing
   * the caller is answered with: what it records has already happened.
   *
   * @param outcome - What came of it.
   * @param draft - What is known of the call.
   * @param code - The library's error code, when the failure has one.
   */
  async recordOutcome(
    outcome: 'succeeded' | 'failed',
    draft: AuditDraft,
    code?: string
  ): Promise<void> {
    await this.write(entry(outcome, draft, code))
  }

  /**
   * Send the event on the application's transport.
   *
   * @returns Whether it was also handed to a path that reaches other instances.
   */
  send(aim: EmitAim, event: string, data: unknown): Promise<boolean> {
    return this.transport.emitReporting(aim, event, data)
  }

  /** One write, bounded by `hookTimeoutMs`, with its failure logged. */
  private async write(record: AdminAuditEntry) {
    const failure = await runHook(
      () => callHostMethod(this.sink, 'record', [record]),
      this.options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
    )
    if (failure !== undefined) {
      logEvent(
        this.logger,
        'error',
        'REALTIME_ADMIN_AUDIT_WRITE_FAILED',
        'An audit record of a test emit could not be written',
        { outcome: record.outcome },
        failure.error
      )
    }
    return failure
  }
}
