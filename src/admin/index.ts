/**
 * @fileoverview The `./admin` subpath: inspection of the running library, and an audited test emit.
 * @layer public
 */
export { BymaxRealtimeAdminModule } from './realtime-admin.module'
export type {
  RealtimeAdminModuleAsyncOptions,
  RealtimeAdminModuleOptions
} from './realtime-admin.module'
export { RealtimeInspectionService } from './realtime-inspection.service'
export { RealtimeTestEmitService } from './realtime-test-emit.service'
export { REALTIME_ADMIN_AUDIT, REALTIME_ADMIN_OPTIONS_TOKEN } from './admin-options'
export type { ResolvedAdminOptions } from './admin-options'
export type {
  AdminActor,
  AdminAuditEntry,
  AdminAuditTarget,
  AdminPage,
  AdminSnapshotOptions,
  AdminTestEmitOptions,
  AdminTransport,
  ClusterInstance,
  ClusterSummary,
  ConnectionTotals,
  ConnectionView,
  GetRoomParams,
  GetRoomPlatformParams,
  InstanceSummary,
  IRealtimeAdminAuditSink,
  ListConnectionsParams,
  ListRoomsParams,
  ListRoomsPlatformParams,
  PlatformEmitTarget,
  PlatformTestEmitParams,
  RealtimeAdminConfig,
  RealtimeAdminOptions,
  RedisLike,
  RoomKind,
  RoomView,
  TenantEmitTarget,
  TenantParams,
  TenantSummary,
  TestEmitParams,
  TestEmitResult
} from './admin.interface'
