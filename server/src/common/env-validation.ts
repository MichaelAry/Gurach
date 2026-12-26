const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const MONGO_PROTOCOLS = new Set(['mongodb:', 'mongodb+srv:']);

export function parseSafeInteger(
  name: string,
  raw: string | undefined,
  fallback: number,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Environment variable ${name} must be a decimal integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Environment variable ${name} is outside its valid range`);
  }
  return value;
}

export function validateHttpUrl(name: string, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Environment variable ${name} must be a valid HTTP(S) URL`);
  }
  if (
    !HTTP_PROTOCOLS.has(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(`Environment variable ${name} must be a valid HTTP(S) base URL without credentials, query, or fragment`);
  }
  return url;
}

export function validateOrigin(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Environment variable ${name} must be a valid HTTP(S) origin`);
  }
  if (
    !HTTP_PROTOCOLS.has(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    raw !== url.origin
  ) {
    throw new Error(`Environment variable ${name} must be an exact HTTP(S) origin without path, query, fragment, or credentials`);
  }
  return raw;
}

export function validateOriginList(name: string, values: readonly string[]): string[] {
  if (values.length === 0) throw new Error(`Environment variable ${name} must contain at least one origin`);
  const origins = values.map((value) => validateOrigin(name, value));
  if (new Set(origins).size !== origins.length) {
    throw new Error(`Environment variable ${name} contains duplicate origins`);
  }
  return origins;
}

export function validateCorsOrigin(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Environment variable ${name} must contain exact HTTP(S) origins`);
  }
  if (
    !HTTP_PROTOCOLS.has(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    url.origin !== raw
  ) {
    throw new Error(`Environment variable ${name} must contain exact HTTP(S) origins without paths, credentials, query, or fragments`);
  }
  return url.origin;
}

export function parseCorsOrigins(name: string, raw: string | undefined, fallback: readonly string[]): string[] {
  const values = raw === undefined
    ? [...fallback]
    : raw.split(',').map((item) => item.trim()).filter(Boolean);
  if (values.length === 0) throw new Error(`Environment variable ${name} must list at least one exact origin`);
  return [...new Set(values.map((value) => validateCorsOrigin(name, value)))];
}

export function validateMongoUri(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Environment variable ${name} must be a valid MongoDB URI`);
  }
  if (
    !MONGO_PROTOCOLS.has(url.protocol) ||
    !url.hostname ||
    url.hash ||
    (url.protocol === 'mongodb+srv:' && url.port !== '')
  ) {
    throw new Error(`Environment variable ${name} must be a MongoDB URI using mongodb:// or mongodb+srv://`);
  }
  return raw;
}

export function redactSecrets(value: string): string {
  return value
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[REDACTED_MONGODB_URI]')
    // Never echo URI credentials, shared-link tokens, or recovery challenge tokens.
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, '$1[REDACTED]@')
    .replace(/(\/playlists\/shared\/)[A-Za-z0-9_-]{20,}/gi, '$1[REDACTED_LINK_TOKEN]')
    .replace(/(\/recovery\/)[A-Za-z0-9._~-]{20,}/gi, '$1[REDACTED]')
    // Authorization, cookie, shared-secret and boundary headers in text or JSON.
    .replace(
      /\b(authorization|proxy-authorization|cookie|set-cookie|x-gurach-cache-secret|x-gurach-edge-secret|x-gurach-boundary|x-gurach-proxy-secret|x-api-key|x-auth-token)\b(["']?\s*[:=]\s*["']?)([^\r\n"',;}]+)/gi,
      '$1$2[REDACTED]',
    )
    // Key/value pairs in logs, JSON-like errors, query strings and form bodies.
    .replace(
      /\b(password|passwd|pwd|secret|token|access_token|refresh_token|api_key|apikey|recovery_email|recoveryEmail|email|code|signature)\b(["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;}\]\r\n]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1 [REDACTED]')
    .replace(/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/g, '[REDACTED_EMAIL]');
}

export function musicBrainzUserAgent(value: string | undefined): string {
  if (!value) return 'Gurach/1.0 (https://github.com/MichaelAry/Gurach/issues)';
  if (!/^Gurach\/[\w.-]+ \((?:https:\/\/[^\s()]+|[^\s()@]+@[^\s()@]+)\)$/.test(value) || value.length > 200) {
    throw new Error('MUSICBRAINZ_USER_AGENT must contain Gurach/version and a contact URL or email');
  }
  return value;
}
