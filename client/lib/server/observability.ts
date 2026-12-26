export const REQUEST_ID_HEADER = 'x-request-id'
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

export type WebLogLevel = 'info' | 'warn' | 'error'

export function resolveRequestId(value: string | null | undefined): string {
  return value && REQUEST_ID_PATTERN.test(value) ? value : globalThis.crypto.randomUUID()
}

function isDynamicSegment(segment: string): boolean {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) ||
    /^[a-f0-9]{24}$/i.test(segment) ||
    /^\d+$/.test(segment) ||
    /^[A-Za-z0-9._~-]{20,}$/.test(segment)
  )
}

/** Safe route label: strips query strings and replaces dynamic/token segments. */
export function normalizeWebRoute(rawPath: string): string {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? ''
  const segments = withoutQuery.split('/').filter(Boolean)
  if (segments.length === 0) return '/'
  return `/${segments.map((segment) => (
    isDynamicSegment(segment) || /^\[[^\]]+\]$/.test(segment)
      ? ':id'
      : segment.slice(0, 64)
  )).join('/')}`
}

function safeField(value: unknown): string | number | boolean | null | undefined {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.replace(/[\r\n\t]+/g, ' ').slice(0, 512)
  return undefined
}

/** Structured web BFF log; callers pass only safe identifiers, codes and numeric results. */
export function writeWebLog(level: WebLogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const record: Record<string, unknown> = {
    ts: new Date().toISOString(),
    service: 'web',
    level,
    event: event.slice(0, 128),
  }
  for (const [key, value] of Object.entries(fields)) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(key)) continue
    const safe = safeField(value)
    if (safe !== undefined) record[key] = safe
  }
  const line = `${JSON.stringify(record)}\n`
  const runtimeProcess = (globalThis as {
    process?: {
      stdout?: { write?: (chunk: string) => unknown }
      stderr?: { write?: (chunk: string) => unknown }
    }
  }).process
  const stream = level === 'warn' || level === 'error' ? runtimeProcess?.stderr : runtimeProcess?.stdout
  if (typeof stream?.write === 'function') {
    stream.write(line)
    return
  }
  if (level === 'warn' || level === 'error') console.error(line.trimEnd())
  else console.info(line.trimEnd())
}
