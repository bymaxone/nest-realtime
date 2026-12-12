/**
 * @fileoverview Public surface of the observability entry point.
 * @layer observability
 *
 * Everything that depends on `@bymax-one/nest-core` or `@prometheus-io/client` is reachable only from here. The
 * package root stays free of both, so an application that publishes no metrics installs neither.
 */
export { RealtimeMetrics } from './realtime-metrics'
export { RealtimePubSubHealthIndicator } from './realtime-health'
