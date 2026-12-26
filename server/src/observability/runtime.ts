import { readdirSync, statfsSync } from 'node:fs';
import { env } from '../common/env.js';
import { metrics, type MetricsRegistry } from './metrics.js';

export function collectRuntimeMetrics(registry: MetricsRegistry = metrics): void {
  const memory = process.memoryUsage();
  registry.setGauge('gurach_process_resident_memory_bytes', {}, memory.rss);
  registry.setGauge('gurach_process_heap_used_bytes', {}, memory.heapUsed);
  registry.setGauge('gurach_process_heap_total_bytes', {}, memory.heapTotal);
  const cpu = process.cpuUsage();
  registry.setGauge('gurach_process_cpu_seconds', { mode: 'user' }, cpu.user / 1_000_000);
  registry.setGauge('gurach_process_cpu_seconds', { mode: 'system' }, cpu.system / 1_000_000);
  try {
    registry.setGauge('gurach_process_open_fds', {}, readdirSync('/proc/self/fd').length);
  } catch { /* Not available on non-Linux hosts. */ }
  for (const [volume, directory] of [['static', env.staticDir], ['staging', env.mediaStagingDir]] as const) {
    try {
      const stats = statfsSync(directory);
      registry.setGauge('gurach_disk_available_bytes', { volume }, Number(stats.bavail) * Number(stats.bsize));
      registry.setGauge('gurach_disk_available_inodes', { volume }, Number(stats.ffree));
    } catch { /* Missing or unsupported directory is ignored; readiness covers data access. */ }
  }
}
