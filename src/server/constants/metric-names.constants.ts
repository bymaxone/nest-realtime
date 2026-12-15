/**
 * @fileoverview The names of the metrics the library registers.
 * @layer contracts
 */

/**
 * Every metric the observability subpath registers, by the quantity it measures. One list, so that what
 * the admin configuration reports cannot drift from what a scrape serves.
 */
export const REALTIME_METRIC_NAMES = {
  CONNECTIONS: 'bymax_realtime_connections',
  CONNECTIONS_REFUSED: 'bymax_realtime_connections_refused_total',
  EVICTIONS: 'bymax_realtime_evictions_total',
  EVENTS_EMITTED: 'bymax_realtime_events_emitted_total',
  SLOW_CONSUMER_DROPS: 'bymax_realtime_slow_consumer_drops_total',
  ADAPTER_PUBLISH_FAILURES: 'bymax_realtime_adapter_publish_failures_total'
} as const
