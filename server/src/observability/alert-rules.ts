export type AlertSeverity = 'critical' | 'high' | 'medium' | 'info';

export type AlertRuleKind =
  | 'http_5xx_rate'
  | 'http_429_rate'
  | 'http_p95_latency'
  | 'job_failures'
  | 'queue_age'
  | 'queue_count'
  | 'event_loop_lag';

export type AlertService = 'next' | 'api' | 'mongodb' | 'media-worker' | 'backup' | 'provider' | 'proxy' | 'operations';
export type AlertLabelKey = 'scenario' | 'component' | 'routePattern' | 'method' | 'statusClass' | 'errorCode' | 'backend' | 'releaseVersion';

export interface AlertRule {
  id: string;
  title: string;
  rule: string;
  service: AlertService;
  severity: AlertSeverity;
  kind: AlertRuleKind;
  threshold: number;
  unit: string;
  minRequests?: number;
  queue?: string;
  impact: string;
  ownerRole: `role-${string}`;
  communicationRole: `role-${string}`;
  escalationRole?: `role-${string}`;
  runbook: `docs/operations/incident-response.md#${string}`;
  closeCondition: string;
  labels: Partial<Record<AlertLabelKey, string>>;
}

export const ALERT_RULES: readonly AlertRule[] = [
  {
    id: 'http-5xx-burst',
    title: 'Elevated HTTP 5xx ratio',
    rule: 'gurach.http.5xx-rate',
    service: 'api',
    severity: 'critical',
    kind: 'http_5xx_rate',
    threshold: 0.05,
    minRequests: 20,
    unit: 'ratio',
    impact: 'API requests fail for users; catalog, login or playback start may be unavailable.',
    ownerRole: 'role-infrastructure',
    communicationRole: 'role-support',
    escalationRole: 'role-service',
    runbook: 'docs/operations/incident-response.md#mongo-unavailable',
    closeCondition: '5xx ratio stays below 2% for an evaluation interval with at least 20 requests.',
    labels: { scenario: 'mongo-unavailable', component: 'api', statusClass: '5xx' },
  },
  {
    id: 'http-429-saturation',
    title: 'Elevated HTTP 429 ratio',
    rule: 'gurach.auth.throttle',
    service: 'api',
    severity: 'high',
    kind: 'http_429_rate',
    threshold: 0.25,
    minRequests: 20,
    unit: 'ratio',
    impact: 'Users and legitimate clients are throttled; normal catalog or login traffic may be blocked.',
    ownerRole: 'role-access',
    communicationRole: 'role-support',
    escalationRole: 'role-infrastructure',
    runbook: 'docs/operations/incident-response.md#mass-login-failures',
    closeCondition: '429 ratio stays below 10% for an evaluation interval with at least 20 requests.',
    labels: { scenario: 'mass-login-failures', component: 'api', statusClass: '4xx', errorCode: 'rate_limited' },
  },
  {
    id: 'http-p95-latency',
    title: 'API p95 latency above budget',
    rule: 'gurach.http.p95-latency',
    service: 'api',
    severity: 'high',
    kind: 'http_p95_latency',
    threshold: 1,
    minRequests: 20,
    unit: 'seconds',
    impact: 'Catalog, search or playback start requests are slow for a large share of callers.',
    ownerRole: 'role-infrastructure',
    communicationRole: 'role-support',
    runbook: 'docs/operations/incident-response.md#mongo-unavailable',
    closeCondition: 'p95 latency stays below 0.3 seconds for an evaluation interval with at least 20 requests.',
    labels: { scenario: 'mongo-unavailable', component: 'api' },
  },
  {
    id: 'background-job-failures',
    title: 'Background jobs failing',
    rule: 'gurach.worker.stuck',
    service: 'media-worker',
    severity: 'high',
    kind: 'job_failures',
    threshold: 3,
    unit: 'count',
    impact: 'Uploads, deletions or cache invalidation retry or stall; catalog content may be delayed or stale.',
    ownerRole: 'role-infrastructure',
    communicationRole: 'role-support',
    escalationRole: 'role-media',
    runbook: 'docs/operations/incident-response.md#stuck-processing',
    closeCondition: 'No failed or lost-lease background attempts for two evaluation intervals and queues drain.',
    labels: { scenario: 'stuck-processing', component: 'worker', errorCode: 'background_failed' },
  },
  {
    id: 'media-queue-stalled',
    title: 'Media operation queue stalled',
    rule: 'gurach.queue.age',
    service: 'media-worker',
    severity: 'medium',
    kind: 'queue_age',
    threshold: 300,
    queue: 'mediaoperations',
    unit: 'seconds',
    impact: 'Background media publication or cleanup is delayed beyond the publication target.',
    ownerRole: 'role-media',
    communicationRole: 'role-support',
    escalationRole: 'role-infrastructure',
    runbook: 'docs/operations/incident-response.md#stuck-processing',
    closeCondition: 'Oldest overdue media operation age stays below 60 seconds.',
    labels: { scenario: 'stuck-processing', component: 'media-queue' },
  },
  {
    id: 'cache-event-backlog',
    title: 'Cache event backlog',
    rule: 'gurach.queue.age',
    service: 'media-worker',
    severity: 'medium',
    kind: 'queue_age',
    threshold: 300,
    queue: 'cacheevents',
    unit: 'seconds',
    impact: 'Catalog, track or comment pages may stay stale after publication, edit or removal.',
    ownerRole: 'role-infrastructure',
    communicationRole: 'role-support',
    runbook: 'docs/operations/incident-response.md#stuck-processing',
    closeCondition: 'Oldest overdue cache event age stays below 60 seconds.',
    labels: { scenario: 'stuck-processing', component: 'cache-events' },
  },
  {
    id: 'event-loop-lag',
    title: 'Node event loop lag',
    rule: 'gurach.api.event-loop-lag',
    service: 'api',
    severity: 'high',
    kind: 'event_loop_lag',
    threshold: 0.5,
    unit: 'seconds',
    impact: 'API latency and responsiveness degrade; timers, uploads and health checks may miss deadlines.',
    ownerRole: 'role-infrastructure',
    communicationRole: 'role-support',
    runbook: 'docs/operations/incident-response.md#mongo-unavailable',
    closeCondition: 'Event loop lag stays below 0.2 seconds for two evaluation intervals.',
    labels: { scenario: 'mongo-unavailable', component: 'api' },
  },
];
