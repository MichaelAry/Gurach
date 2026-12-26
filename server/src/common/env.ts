/**
 * Единая точка чтения переменных окружения на сервере.
 *
 * Правила:
 *  - в development все адреса по умолчанию указывают на localhost,
 *    поэтому проект запускается без единого .env-файла;
 *  - в production небезопасные/неоднозначные значения (публичный адрес,
 *    строка подключения к БД) обязательны — сервер упадёт с понятной ошибкой,
 *    а не будет молча отдавать localhost-ссылки;
 *  - никакие секреты в коде не хранятся: только defaults для локальной разработки.
 *
 * `server/.env` читается здесь, ДО модульных констант, которые
 * импортируют этот файл. Путь явный (от каталога server/), поэтому файл
 * находится независимо от cwd: `cd server && npm run start:dev` и
 * `node server/dist/main.js` из корня репозитория дают одинаковый результат.
 */
import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSafeInteger, validateHttpUrl, validateMongoUri, validateOriginList } from './env-validation.js';
import { loadSecretRing, validateSharedSecretRing } from './secrets.js';
import { createMongoClientOptions, parseWriteConcernMode } from './mongo-options.js';

/**
 * Корень каталога `server` и в dev (`src/common/env.ts`), и в prod
 * (`dist/common/env.js`): `path.dirname(file)` + `../..`.
 */
export const SERVER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

// Shell-переменные имеют приоритет: dotenv не перезаписывает уже заданные.
// quiet: не засорять логи баннером о загруженном файле.
loadDotenv({ path: path.join(SERVER_ROOT, '.env'), quiet: true });

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

function raw(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === '' ? undefined : value;
}

function str(name: string, fallback: string): string {
  return raw(name) ?? fallback;
}

function optionalStr(name: string): string | undefined {
  return raw(name);
}

function int(name: string, fallback: number): number {
  return parseSafeInteger(name, raw(name), fallback, 1);
}

function port(name: string, fallback: number): number {
  const value = int(name, fallback);
  if (value < 1 || value > 65535) {
    throw new Error(`Environment variable ${name} must be a valid port (1..65535), got ${value}`);
  }
  return value;
}

function list(name: string, fallback: string[]): string[] {
  const value = raw(name);
  if (value === undefined) return fallback;

  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  return items.length > 0 ? items : fallback;
}

/** Убирает хвостовые слэши, чтобы `${url}/path` не давал двойной слэш. */
function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function buildMongoUri(): string {
  const explicit = optionalStr('MONGODB_URI');
  if (explicit) return validateMongoUri('MONGODB_URI', explicit);

  // В production нельзя молча подключаться к localhost: либо полная строка,
  // либо хотя бы явный хост БД (тогда URI собирается из частей).
  if (IS_PRODUCTION && !raw('MONGODB_HOST')) {
    throw new Error(
      'MONGODB_URI (or MONGODB_HOST) is not set. In production the database connection must be provided explicitly (see server/.env.example).',
    );
  }

  const host = str('MONGODB_HOST', 'localhost');
  const portNumber = port('MONGODB_PORT', 27017);
  const database = str('MONGODB_DATABASE', 'nest');
  const user = optionalStr('MONGODB_USER');
  const password = optionalStr('MONGODB_PASSWORD');
  const authSource = str('MONGODB_AUTH_SOURCE', 'admin');

  const credentials = user ? `${encodeURIComponent(user)}:${encodeURIComponent(password ?? '')}@` : '';
  const auth = user ? `?authSource=${encodeURIComponent(authSource)}` : '';

  // Локальный MongoDB без авторизации — рабочий default для разработки.
  return validateMongoUri('MONGODB_URI', `mongodb://${credentials}${host}:${portNumber}/${database}${auth}`);
}

const portNumber = port('PORT', 5000);

const publicUrl = trimTrailingSlashes(validateHttpUrl('PUBLIC_URL', str('PUBLIC_URL', `http://localhost:${portNumber}`)).toString());

const cacheEventUrlsRaw = optionalStr('CACHE_EVENT_URLS');
const cacheEventUrl = optionalStr('CACHE_EVENT_URL');
if (cacheEventUrlsRaw && cacheEventUrl) {
  throw new Error('Set either CACHE_EVENT_URLS or CACHE_EVENT_URL, not both');
}
const cacheEventTargets = [...new Set(
  (cacheEventUrlsRaw ?? cacheEventUrl ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value, index) => validateHttpUrl(cacheEventUrlsRaw ? `CACHE_EVENT_URLS[${index}]` : 'CACHE_EVENT_URL', value).toString()),
)];
if (cacheEventTargets.length > 64) throw new Error('CACHE_EVENT_URLS must contain at most 64 unique targets');
const cacheEventSecrets = validateSharedSecretRing('CACHE_EVENT_SECRET', loadSecretRing('CACHE_EVENT_SECRET'));
const cacheEventSecret = cacheEventSecrets[0];
const cacheEventPreviousSecret = cacheEventSecrets[1];
if ((cacheEventTargets.length > 0) !== Boolean(cacheEventSecret)) {
  throw new Error('CACHE_EVENT_URLS (or CACHE_EVENT_URL) and CACHE_EVENT_SECRET must be configured together');
}
if (IS_PRODUCTION && (!cacheEventTargets.length || !cacheEventSecret)) {
  throw new Error('CACHE_EVENT_URLS (or CACHE_EVENT_URL) and CACHE_EVENT_SECRET are required in production for durable cache invalidation');
}

if (IS_PRODUCTION && !raw('PUBLIC_URL')) {
  throw new Error(
    'PUBLIC_URL is not set. In production it must point to the public address of this API (e.g. https://api.example.com), otherwise media links will point to localhost.',
  );
}

const recoveryUrl = optionalStr('RECOVERY_DELIVERY_URL');
const recoverySecrets = validateSharedSecretRing('RECOVERY_DELIVERY_SECRET', loadSecretRing('RECOVERY_DELIVERY_SECRET'));
const recoverySecret = recoverySecrets[0];
const recoveryPreviousSecret = recoverySecrets[1];
if (Boolean(recoveryUrl) !== Boolean(recoverySecret)) throw new Error('Recovery delivery URL and secret must be configured together');
if (recoveryUrl && new URL(validateHttpUrl('RECOVERY_DELIVERY_URL', recoveryUrl)).protocol !== 'https:') throw new Error('Recovery delivery requires HTTPS');
const publicRegistration = str('PUBLIC_REGISTRATION_ENABLED', 'false');
if (!['true', 'false'].includes(publicRegistration)) throw new Error('PUBLIC_REGISTRATION_ENABLED must be true or false');
if (publicRegistration === 'true' && (!recoveryUrl || !recoverySecret)) throw new Error('Public registration requires configured recovery delivery');
const throttleStorage = str('THROTTLE_STORAGE', 'mongo');
if (throttleStorage !== 'mongo' && throttleStorage !== 'memory') {
  throw new Error('THROTTLE_STORAGE must be mongo or memory');
}

const proxySecrets = validateSharedSecretRing('BFF_PROXY_SECRET', loadSecretRing('BFF_PROXY_SECRET'));
const proxySecret = proxySecrets[0];

const fieldKeyringFile = optionalStr('FIELD_ENCRYPTION_KEYRING_FILE');
const fieldKeyringBase64 = optionalStr('FIELD_ENCRYPTION_KEYRING_BASE64');
if (fieldKeyringFile && fieldKeyringBase64) {
  throw new Error('FIELD_ENCRYPTION_KEYRING_FILE and FIELD_ENCRYPTION_KEYRING_BASE64 cannot both be set');
}
if (IS_PRODUCTION && !fieldKeyringFile && !fieldKeyringBase64) {
  throw new Error('FIELD_ENCRYPTION_KEYRING_FILE (preferred) or FIELD_ENCRYPTION_KEYRING_BASE64 is required in production to encrypt personal fields at rest');
}

const mongoAppName = str('MONGODB_APP_NAME', 'gurach-api');
if (!/^[A-Za-z0-9._-]{1,64}$/.test(mongoAppName)) throw new Error('MONGODB_APP_NAME must contain 1–64 URL-safe characters');
const mongoMaxPoolSize = parseSafeInteger('MONGODB_MAX_POOL_SIZE', raw('MONGODB_MAX_POOL_SIZE'), 20, 1, 200);
const mongoMinPoolSize = parseSafeInteger('MONGODB_MIN_POOL_SIZE', raw('MONGODB_MIN_POOL_SIZE'), 0, 0, 200);
if (mongoMinPoolSize > mongoMaxPoolSize) throw new Error('MONGODB_MIN_POOL_SIZE cannot exceed MONGODB_MAX_POOL_SIZE');
const mongoServerSelectionTimeoutMs = parseSafeInteger('MONGODB_SERVER_SELECTION_TIMEOUT_MS', raw('MONGODB_SERVER_SELECTION_TIMEOUT_MS'), 10_000, 250, 120_000);
const mongoConnectTimeoutMs = parseSafeInteger('MONGODB_CONNECT_TIMEOUT_MS', raw('MONGODB_CONNECT_TIMEOUT_MS'), 10_000, 250, 120_000);
const mongoSocketTimeoutMs = parseSafeInteger('MONGODB_SOCKET_TIMEOUT_MS', raw('MONGODB_SOCKET_TIMEOUT_MS'), 30_000, 1_000, 300_000);
const mongoWTimeoutMs = parseSafeInteger('MONGODB_W_TIMEOUT_MS', raw('MONGODB_W_TIMEOUT_MS'), 10_000, 250, 120_000);
const mongoWriteConcernMode = parseWriteConcernMode(raw('MONGODB_WRITE_CONCERN'), IS_PRODUCTION);

const shutdownDrainMs = parseSafeInteger('SHUTDOWN_DRAIN_MS', raw('SHUTDOWN_DRAIN_MS'), 10_000, 0, 120_000);
const shutdownDrainDelayMs = parseSafeInteger('SHUTDOWN_DRAIN_DELAY_MS', raw('SHUTDOWN_DRAIN_DELAY_MS'), 1_000, 0, 60_000);
if (shutdownDrainDelayMs > shutdownDrainMs) {
  throw new Error('SHUTDOWN_DRAIN_DELAY_MS must not exceed SHUTDOWN_DRAIN_MS');
}
const corsOrigins = validateOriginList('CORS_ORIGINS', list('CORS_ORIGINS', ['http://localhost:3000']));

export const env = {
  publicRegistration: publicRegistration === 'true',
  recovery: { deliveryUrl: recoveryUrl, secret: recoverySecret, previousSecret: recoveryPreviousSecret, ttlMs: 15 * 60_000 },
  proxySecret,
  proxySecrets,

  /** Personal-field encryption keyring (server only); see field-encryption.ts. */
  fieldEncryption: { keyringFile: fieldKeyringFile, keyringBase64: fieldKeyringBase64 },
  accountQuotaBytes: int('ACCOUNT_QUOTA_MB', 1024) * 1024 * 1024,
  accountQuotaTracks: int('ACCOUNT_QUOTA_TRACKS', 1000),
  isProduction: IS_PRODUCTION,
  nodeEnv: str('NODE_ENV', 'development'),

  /** Интерфейс, который слушает Nest. В dev — только loopback. */
  host: str('HOST', IS_PRODUCTION ? '0.0.0.0' : 'localhost'),
  port: portNumber,

  /** Публичный адрес API (для абсолютных ссылок на статику). */
  publicUrl,

  /** Whitelist для браузерных запросов (CORS). */
  corsOrigins,

  shutdown: {
    drainMs: shutdownDrainMs,
    drainDelayMs: shutdownDrainDelayMs,
  },

  mongodbUri: buildMongoUri(),
  mongoClientOptions: createMongoClientOptions({
    appName: mongoAppName,
    minPoolSize: mongoMinPoolSize,
    maxPoolSize: mongoMaxPoolSize,
    serverSelectionTimeoutMS: mongoServerSelectionTimeoutMs,
    connectTimeoutMS: mongoConnectTimeoutMs,
    socketTimeoutMS: mongoSocketTimeoutMs,
    wTimeoutMS: mongoWTimeoutMs,
    writeConcernMode: mongoWriteConcernMode,
  }),

  /** Абсолютный путь к каталогу статики; относительный считается от server/. */
  staticDir: path.resolve(SERVER_ROOT, str('STATIC_DIR', 'static')),

  /** Закрытый каталог промежуточной загрузки, не обслуживается веб-сервером. */
  mediaStagingDir: path.resolve(SERVER_ROOT, str('MEDIA_STAGING_DIR', '.local/media-staging')),

  /** Путь к системному ffprobe; media validation fails closed if it is unavailable. */
  ffprobePath: str('FFPROBE_PATH', 'ffprobe'),
  ffmpegPath: str('FFMPEG_PATH', 'ffmpeg'),
  fpcalcPath: str('FPCALC_PATH', 'fpcalc'),
  mediaPrlimitPath: str('MEDIA_PRLIMIT_PATH', 'prlimit'),

  /** Максимальный размер одного загружаемого файла. */
  uploadMaxBytes: int('UPLOAD_MAX_MB', 50) * 1024 * 1024,

  /** Initial delay between durable media cleanup worker polls. */
  maintenancePollIntervalMs: int('MAINTENANCE_POLL_INTERVAL_MS', 5_000),

  cacheEvents: {
    callbackUrl: cacheEventTargets[0],
    targets: cacheEventTargets,
    secret: cacheEventSecret,
    previousSecret: cacheEventPreviousSecret,
  },

  throttle: {
    storage: throttleStorage as 'mongo' | 'memory',
    ttlMs: int('THROTTLE_TTL_MS', 60_000),
    limit: int('THROTTLE_LIMIT', 100),
    listenLimit: int('THROTTLE_LISTEN_LIMIT', 10),
  },
} as const;

/** Абсолютный URL к пути API/статики: apiUrl('/static/audio/x.mp3'). */
export function apiUrl(pathname: string): string {
  return `${env.publicUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
}
