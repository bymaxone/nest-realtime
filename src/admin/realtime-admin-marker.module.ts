/**
 * @fileoverview The module that tells the capability contributor an admin module is registered.
 * @layer composition
 *
 * A provider is visible to the global realtime module only when the module providing it is global.
 * The admin module is not global unless its options say so, so it imports this one, which is. The
 * marker holds `true` and nothing else; the module is a static class, so Nest keeps one instance
 * however many times the admin module is registered.
 */
import { Global, Module } from '@nestjs/common'
import { REALTIME_ADMIN_MARKER_TOKEN } from '@bymax-one/nest-realtime/internal'

/** Provides {@link REALTIME_ADMIN_MARKER_TOKEN} to the whole application. */
@Global()
@Module({
  providers: [{ provide: REALTIME_ADMIN_MARKER_TOKEN, useValue: true }],
  exports: [REALTIME_ADMIN_MARKER_TOKEN]
})
export class RealtimeAdminMarkerModule {}
