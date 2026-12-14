/**
 * @fileoverview Writes this instance's figures to the snapshot store while the application runs.
 * @layer infrastructure
 *
 * A failure is logged and nothing else: the cluster view is a report about the transports, and no
 * connection and no emit depends on it.
 */
import { Inject, Injectable, Logger } from '@nestjs/common'
import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common'
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  REALTIME_OPTIONS_TOKEN,
  logEvent,
  runHook,
  windowedReport
} from '@bymax-one/nest-realtime/internal'
import type { BymaxRealtimeModuleOptions } from '@bymax-one/nest-realtime/internal'
import { REALTIME_ADMIN_OPTIONS_TOKEN } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'
import { RealtimeInspectionService } from './realtime-inspection.service'
import { SnapshotStore } from './snapshot-store'

/** Reports this instance to the cluster view on a timer, and takes it out when the application stops. */
@Injectable()
export class SnapshotPublisher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('BymaxRealtimeAdminModule')
  private readonly store: SnapshotStore | undefined
  private timer: NodeJS.Timeout | undefined
  private writing: Promise<void> | undefined
  private lastError: unknown
  private readonly failures = windowedReport(
    () => 0,
    (count) =>
      logEvent(
        this.logger,
        'warn',
        'REALTIME_ADMIN_SNAPSHOT_FAILED',
        'The snapshot of this instance could not be written or removed',
        { failures: count },
        this.lastError
      )
  )

  constructor(
    @Inject(RealtimeInspectionService) private readonly inspection: RealtimeInspectionService,
    @Inject(REALTIME_ADMIN_OPTIONS_TOKEN) private readonly adminOptions: ResolvedAdminOptions,
    @Inject(REALTIME_OPTIONS_TOKEN) options: BymaxRealtimeModuleOptions
  ) {
    const { snapshots } = adminOptions
    this.store =
      snapshots === undefined
        ? undefined
        : new SnapshotStore(snapshots, options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS)
  }

  /** Reports at once, without holding up the boot, and then on every interval. */
  onApplicationBootstrap(): void {
    const { snapshots } = this.adminOptions
    if (snapshots === undefined) return
    this.publish()
    this.timer = setInterval(() => this.publish(), snapshots.intervalMs)
    this.timer.unref()
  }

  /** Stops the timer and removes this instance's field, after a write already on its way. */
  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer)
    const { store } = this
    if (store === undefined) return
    await this.writing
    await this.attempt(() => store.removeOwn(this.inspection.snapshot(Date.now()).instanceId))
    this.failures.stop()
  }

  /** Writes a snapshot, unless the one before is still on its way. */
  private publish(): void {
    const { store } = this
    if (store === undefined || this.writing !== undefined) return
    this.writing = this.attempt(() => store.write(this.inspection.snapshot(Date.now()))).finally(
      () => {
        this.writing = undefined
      }
    )
  }

  private async attempt(work: () => Promise<void>): Promise<void> {
    const failure = await runHook(work)
    if (failure === undefined) return
    this.lastError = failure.error
    this.failures((count) => count + 1)
  }
}
