import { MongoClient, type Db, type Document } from 'mongodb';
import { redactSecrets } from '../common/env-validation.js';

export const RUNTIME_ROLE = 'gurachRuntime';
export const RUNTIME_ROLE_ACTIONS = [
  'find', 'insert', 'update', 'remove', 'killCursors',
  'listCollections', 'listIndexes', 'collStats', 'dbStats',
] as const;

interface RoleConfig {
  database: string;
  appUser: string;
  appPassword: string;
  migratorUser: string;
  migratorPassword: string;
  monitorUser: string;
  monitorPassword: string;
  backupUser: string;
  backupPassword: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function identifier(name: string, value: string): string {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(value)) throw new Error(`${name} has an invalid format`);
  return value;
}

function password(name: string, value: string): string {
  if (value.length < 24 || value.length > 256) throw new Error(`${name} must contain 24-256 characters`);
  return value;
}

export function roleConfigFromEnv(): RoleConfig {
  return {
    database: identifier('GURACH_ROLES_DATABASE', requiredEnv('GURACH_ROLES_DATABASE')),
    appUser: identifier('GURACH_APP_USER', requiredEnv('GURACH_APP_USER')),
    appPassword: password('GURACH_APP_PASSWORD', requiredEnv('GURACH_APP_PASSWORD')),
    migratorUser: identifier('GURACH_MIGRATOR_USER', requiredEnv('GURACH_MIGRATOR_USER')),
    migratorPassword: password('GURACH_MIGRATOR_PASSWORD', requiredEnv('GURACH_MIGRATOR_PASSWORD')),
    monitorUser: identifier('GURACH_MONITOR_USER', requiredEnv('GURACH_MONITOR_USER')),
    monitorPassword: password('GURACH_MONITOR_PASSWORD', requiredEnv('GURACH_MONITOR_PASSWORD')),
    backupUser: identifier('GURACH_BACKUP_USER', requiredEnv('GURACH_BACKUP_USER')),
    backupPassword: password('GURACH_BACKUP_PASSWORD', requiredEnv('GURACH_BACKUP_PASSWORD')),
  };
}

async function roleExists(db: Db, role: string): Promise<boolean> {
  const result = await db.command({ rolesInfo: { role, db: db.databaseName } });
  return Array.isArray(result.roles) && result.roles.length > 0;
}

async function userExists(db: Db, user: string): Promise<boolean> {
  const result = await db.command({ usersInfo: { user, db: db.databaseName } });
  return Array.isArray(result.users) && result.users.length > 0;
}

async function upsertUser(db: Db, user: string, pwd: string, roles: Document[]): Promise<void> {
  if (await userExists(db, user)) {
    await db.command({ updateUser: user, pwd, roles });
  } else {
    await db.command({ createUser: user, pwd, roles });
  }
}

export async function provisionMongoRoles(client: MongoClient, config: RoleConfig): Promise<Record<string, unknown>> {
  const target = client.db(config.database);
  const admin = client.db('admin');
  const appRole = {
    role: RUNTIME_ROLE,
    db: config.database,
  };
  const runtimePrivileges = [{
    resource: { db: config.database, collection: '' },
    actions: [...RUNTIME_ROLE_ACTIONS],
  }];
  if (await roleExists(target, RUNTIME_ROLE)) {
    await target.command({ updateRole: RUNTIME_ROLE, privileges: runtimePrivileges, roles: [] });
  } else {
    await target.command({ createRole: RUNTIME_ROLE, privileges: runtimePrivileges, roles: [] });
  }

  await upsertUser(target, config.appUser, config.appPassword, [appRole]);
  await upsertUser(target, config.migratorUser, config.migratorPassword, [
    { role: 'readWrite', db: config.database },
    { role: 'dbAdmin', db: config.database },
  ]);
  await upsertUser(admin, config.monitorUser, config.monitorPassword, [
    { role: 'clusterMonitor', db: 'admin' },
  ]);
  await upsertUser(admin, config.backupUser, config.backupPassword, [
    { role: 'backup', db: 'admin' },
  ]);
  return {
    database: config.database,
    runtimeRole: appRole,
    appUser: config.appUser,
    migratorUser: config.migratorUser,
    monitorUser: config.monitorUser,
    backupUser: config.backupUser,
  };
}

async function main(): Promise<void> {
  const uri = process.env.MONGODB_ADMIN_URI;
  if (!uri) throw new Error('MONGODB_ADMIN_URI is required');
  const config = roleConfigFromEnv();
  const client = new MongoClient(uri, { appName: 'gurach-roles', serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const result = await provisionMongoRoles(client, config);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await client.close();
  }
}

if (process.argv[1]?.endsWith('mongo-roles.js') || process.argv[1]?.endsWith('mongo-roles.ts')) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Role provisioning failed';
    process.stderr.write(`${redactSecrets(message)}\n`);
    process.exitCode = 1;
  });
}
