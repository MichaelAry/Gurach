import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { provisionMongoRoles, RUNTIME_ROLE, RUNTIME_ROLE_ACTIONS } from '../src/scripts/mongo-roles.js';

const rootUri = process.env.MONGO_TEST_ROOT_URI;
if (!rootUri) throw new Error('MONGO_TEST_ROOT_URI is required for Mongo role integration tests');

describe('MongoDB role separation (isolated replica set)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const databaseName = `gurach_test_roles_${suffix}`;
  const appUser = `app_${suffix}`;
  const migratorUser = `migrator_${suffix}`;
  const monitorUser = `monitor_${suffix}`;
  const backupUser = `backup_${suffix}`;
  const passwords = {
    appUser: randomBytes(32).toString('hex'),
    migratorUser: randomBytes(32).toString('hex'),
    monitorUser: randomBytes(32).toString('hex'),
    backupUser: randomBytes(32).toString('hex'),
  };
  let adminClient: MongoClient;
  let appClient: MongoClient | undefined;
  let migratorClient: MongoClient | undefined;
  let monitorClient: MongoClient | undefined;
  let backupClient: MongoClient | undefined;

  const uriFor = (user: string, password: string, authSource: string) => {
    const url = new URL(rootUri!);
    url.username = user;
    url.password = password;
    url.pathname = `/${databaseName}`;
    url.searchParams.set('authSource', authSource);
    url.searchParams.set('replicaSet', 'rs0');
    url.searchParams.set('directConnection', 'true');
    return url.toString();
  };

  beforeAll(async () => {
    adminClient = new MongoClient(rootUri!, { serverSelectionTimeoutMS: 10_000 });
    await adminClient.connect();
    await provisionMongoRoles(adminClient, {
      database: databaseName,
      appUser, appPassword: passwords.appUser,
      migratorUser, migratorPassword: passwords.migratorUser,
      monitorUser, monitorPassword: passwords.monitorUser,
      backupUser, backupPassword: passwords.backupUser,
    });
  });

  afterAll(async () => {
    await Promise.all([appClient, migratorClient, monitorClient, backupClient].map(client => client ? client.close().catch(() => undefined) : Promise.resolve()));
    await adminClient.db('admin').command({ dropUser: monitorUser }).catch(() => undefined);
    await adminClient.db('admin').command({ dropUser: backupUser }).catch(() => undefined);
    const target = adminClient.db(databaseName);
    await target.command({ dropUser: appUser }).catch(() => undefined);
    await target.command({ dropUser: migratorUser }).catch(() => undefined);
    await target.command({ dropRole: RUNTIME_ROLE }).catch(() => undefined);
    await adminClient.db(databaseName).dropDatabase().catch(() => undefined);
    await adminClient?.close();
  });

  it('allows runtime CRUD without DDL and keeps migrator, monitoring and backup roles separate', async () => {
    const appRole = await adminClient.db(databaseName).command({
      rolesInfo: { role: RUNTIME_ROLE, db: databaseName }, showPrivileges: true,
    });
    const actions = appRole.roles[0].privileges.flatMap((entry: { actions: string[] }) => entry.actions) as string[];
    expect(actions.sort()).toEqual([...RUNTIME_ROLE_ACTIONS].sort());
    expect(actions).not.toContain('createIndex');
    expect(actions).not.toContain('createCollection');
    expect(actions).not.toContain('dropDatabase');

    appClient = new MongoClient(uriFor(appUser, passwords.appUser, databaseName), { serverSelectionTimeoutMS: 10_000 });
    await appClient.connect();
    const appDb = appClient.db(databaseName);
    const itemId = new ObjectId();
    await appDb.collection('runtime_items').insertOne({ _id: itemId, value: 1 });
    await appDb.collection('runtime_items').updateOne({ _id: itemId }, { $set: { value: 2 } });
    expect(await appDb.collection('runtime_items').findOne({ _id: itemId })).toMatchObject({ value: 2 });
    await appDb.collection<{ _id: string }>('_gurach_rate_limits').updateOne({ _id: 'probe' }, { $set: { hits: 1, expireAt: new Date() } }, { upsert: true });
    await appDb.collection<{ _id: string }>('_gurach_upload_slots').updateOne({ _id: 'global' }, { $set: { leases: [], expireAt: new Date() } }, { upsert: true });
    await expect(appDb.collection('runtime_items').createIndex({ value: 1 }))
      .rejects.toMatchObject({ code: 13 });

    migratorClient = new MongoClient(uriFor(migratorUser, passwords.migratorUser, databaseName), { serverSelectionTimeoutMS: 10_000 });
    await migratorClient.connect();
    const migratorDb = migratorClient.db(databaseName);
    await migratorDb.collection('runtime_items').createIndex({ value: 1 }, { name: 'migrator_index' });
    expect((await migratorDb.collection('runtime_items').listIndexes().toArray()).some(index => index.name === 'migrator_index')).toBe(true);
    const migratorStatus = await migratorDb.command({ connectionStatus: 1 });
    expect(migratorStatus.authInfo.authenticatedUserRoles).toEqual(expect.arrayContaining([
      { role: 'readWrite', db: databaseName }, { role: 'dbAdmin', db: databaseName },
    ]));

    monitorClient = new MongoClient(uriFor(monitorUser, passwords.monitorUser, 'admin'), { serverSelectionTimeoutMS: 10_000 });
    await monitorClient.connect();
    await expect(monitorClient.db('admin').command({ replSetGetStatus: 1 })).resolves.toMatchObject({ ok: 1 });
    await expect(monitorClient.db(databaseName).collection('runtime_items').insertOne({ _id: new ObjectId() }))
      .rejects.toMatchObject({ code: 13 });

    backupClient = new MongoClient(uriFor(backupUser, passwords.backupUser, 'admin'), { serverSelectionTimeoutMS: 10_000 });
    await backupClient.connect();
    await expect(backupClient.db('admin').command({ listDatabases: 1 })).resolves.toMatchObject({ ok: 1 });
    await expect(backupClient.db(databaseName).collection('runtime_items').insertOne({ _id: new ObjectId() }))
      .rejects.toMatchObject({ code: 13 });
  });
});
