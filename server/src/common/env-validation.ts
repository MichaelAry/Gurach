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

export interface ParsedMongoUri {
  protocol: string;
  username?: string;
  password?: string;
  hosts: string[];
  database?: string;
  query?: string;
}

export function parseMongoUri(raw: string): ParsedMongoUri {
  if (!/^mongodb(?:\+srv)?:\/\//i.test(raw) || raw.length > 4096 || raw.includes('#') ||
      Array.from(raw).some((character) => character.charCodeAt(0) <= 0x20 || character.charCodeAt(0) === 0x7f)) {
    throw new Error('Invalid MongoDB URI');
  }
  const match = /^(mongodb(?:\+srv)?):\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?$/i.exec(raw);
  if (!match || !match[2]) throw new Error('Invalid MongoDB URI');
  const protocol = `${match[1].toLowerCase()}:`;
  if (!MONGO_PROTOCOLS.has(protocol)) throw new Error('Invalid MongoDB URI');
  const authority = match[2];
  const at = authority.lastIndexOf('@');
  let userinfo: string | undefined;
  let hostPart = authority;
  if (at >= 0) {
    userinfo = authority.slice(0, at);
    hostPart = authority.slice(at + 1);
    if (!userinfo || !hostPart) throw new Error('Invalid MongoDB URI');
  }
  let username: string | undefined;
  let password: string | undefined;
  if (userinfo !== undefined) {
    const separator = userinfo.indexOf(':');
    const rawUser = separator < 0 ? userinfo : userinfo.slice(0, separator);
    const rawPassword = separator < 0 ? undefined : userinfo.slice(separator + 1);
    try {
      username = decodeURIComponent(rawUser);
      password = rawPassword === undefined ? undefined : decodeURIComponent(rawPassword);
    } catch {
      throw new Error('Invalid MongoDB URI');
    }
    if (!username) throw new Error('Invalid MongoDB URI');
  }
  const hosts = hostPart.split(',');
  if (hosts.some(host => !host)) throw new Error('Invalid MongoDB URI');
  if (protocol === 'mongodb+srv:') {
    if (hosts.length !== 1 || !/^[A-Za-z0-9.-]+$/.test(hosts[0])) throw new Error('Invalid MongoDB URI');
  } else {
    for (const host of hosts) {
      if (host.startsWith('[')) {
        const end = host.indexOf(']');
        if (end < 2) throw new Error('Invalid MongoDB URI');
        const rest = host.slice(end + 1);
        if (rest && (!/^:\d+$/.test(rest) || !validPort(rest.slice(1)))) throw new Error('Invalid MongoDB URI');
      } else {
        const separator = host.lastIndexOf(':');
        const hostname = separator < 0 ? host : host.slice(0, separator);
        if (!/^[A-Za-z0-9._-]+$/.test(hostname)) throw new Error('Invalid MongoDB URI');
        if (separator >= 0 && !/^:\d+$/.test(host.slice(separator)) || (separator >= 0 && !validPort(host.slice(separator + 1)))) {
          throw new Error('Invalid MongoDB URI');
        }
      }
    }
  }
  let database: string | undefined;
  if (match[3]) {
    try { database = decodeURIComponent(match[3].split('/')[0]); } catch { throw new Error('Invalid MongoDB URI'); }
  }
  return {
    protocol,
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    hosts,
    ...(database ? { database } : {}),
    ...(match[4] !== undefined ? { query: match[4] } : {}),
  };
}

function validPort(raw: string): boolean {
  if (!/^\d{1,5}$/.test(raw)) return false;
  const port = Number(raw);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535;
}

export function validateMongoUri(name: string, raw: string): string {
  try {
    const parsed = parseMongoUri(raw);
    if (!MONGO_PROTOCOLS.has(parsed.protocol)) throw new Error('scheme');
  } catch {
    throw new Error(`Environment variable ${name} must be a valid MongoDB URI using mongodb:// or mongodb+srv://`);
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
