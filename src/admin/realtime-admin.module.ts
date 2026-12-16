/**
 * @fileoverview The module an application imports to read what the library holds.
 * @layer composition
 *
 * It needs `BymaxRealtimeModule` or `BymaxRealtimeWebSocketModule` in the same application: both are
 * global, and the services here are built on what they export. It ships no controller and no guard:
 * the application's own controllers call the services, behind the application's own guards.
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, InjectionToken, ModuleMetadata, Provider } from '@nestjs/common'
import { REALTIME_ADMIN_OPTIONS_TOKEN, resolveAdminOptions } from './admin-options'
import { RealtimeAdminMarkerModule } from './realtime-admin-marker.module'
import { RealtimeReads } from './admin-reads'
import type { RealtimeAdminOptions } from './admin.interface'
import { RealtimeInspectionService } from './realtime-inspection.service'
import { RealtimeTestEmitService } from './realtime-test-emit.service'
import { SnapshotPublisher } from './snapshot-publisher'
import { TestEmitSender } from './test-emit-sender'

/** What `forRoot` takes. */
export interface RealtimeAdminModuleOptions extends RealtimeAdminOptions {
  /** Modules that provide what the services need, such as the audit sink. */
  readonly imports?: ModuleMetadata['imports']
  /** Makes the services injectable everywhere. `false` when left out. */
  readonly isGlobal?: boolean
}

/** What `forRootAsync` takes. */
export interface RealtimeAdminModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  readonly inject?: readonly InjectionToken[]
  readonly useFactory: (...args: never[]) => RealtimeAdminOptions | Promise<RealtimeAdminOptions>
  /** Makes the services injectable everywhere. `false` when left out. */
  readonly isGlobal?: boolean
}

/** The module's definition around whichever provider yields the options. */
function definition(
  options: Provider,
  isGlobal: boolean,
  imports: NonNullable<ModuleMetadata['imports']>
): DynamicModule {
  return {
    module: BymaxRealtimeAdminModule,
    global: isGlobal,
    imports: [RealtimeAdminMarkerModule, ...imports],
    providers: [
      options,
      RealtimeReads,
      RealtimeInspectionService,
      SnapshotPublisher,
      TestEmitSender,
      RealtimeTestEmitService
    ],
    exports: [RealtimeInspectionService, RealtimeTestEmitService, REALTIME_ADMIN_OPTIONS_TOKEN]
  }
}

/** Administration of the realtime library: inspection, and an audited test emit. */
@Module({})
export class BymaxRealtimeAdminModule {
  /**
   * Wire the module with options known at once.
   *
   * @param options - Every part is optional.
   * @throws Error carrying `REALTIME_INVALID_OPTIONS`.
   */
  static forRoot(options: RealtimeAdminModuleOptions = {}): DynamicModule {
    const provider = {
      provide: REALTIME_ADMIN_OPTIONS_TOKEN,
      useValue: resolveAdminOptions(options)
    }
    return definition(provider, options.isGlobal === true, options.imports ?? [])
  }

  /** Wire the module with options a factory builds. */
  static forRootAsync(options: RealtimeAdminModuleAsyncOptions): DynamicModule {
    const { useFactory } = options
    const provider: Provider = {
      provide: REALTIME_ADMIN_OPTIONS_TOKEN,
      useFactory: async (...args: never[]) => resolveAdminOptions(await useFactory(...args)),
      inject: [...(options.inject ?? [])]
    }
    return definition(provider, options.isGlobal === true, options.imports ?? [])
  }
}
