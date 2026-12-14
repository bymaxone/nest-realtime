/**
 * @fileoverview The `./admin` subpath: read-only inspection of the running library.
 * @layer public
 */
export { BymaxRealtimeAdminModule } from './realtime-admin.module'
export type {
  RealtimeAdminModuleAsyncOptions,
  RealtimeAdminModuleOptions
} from './realtime-admin.module'
export { RealtimeInspectionService } from './realtime-inspection.service'
export { REALTIME_ADMIN_OPTIONS_TOKEN } from './admin-options'
export type { ResolvedAdminOptions } from './admin-options'
export type {
  AdminPage,
  AdminSnapshotOptions,
  AdminTransport,
  ClusterInstance,
  ClusterSummary,
  ConnectionTotals,
  ConnectionView,
  GetRoomParams,
  GetRoomPlatformParams,
  InstanceSummary,
  ListConnectionsParams,
  ListRoomsParams,
  ListRoomsPlatformParams,
  RealtimeAdminConfig,
  RealtimeAdminOptions,
  RedisLike,
  RoomKind,
  RoomView,
  TenantParams,
  TenantSummary
} from './admin.interface'
