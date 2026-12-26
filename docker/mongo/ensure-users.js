const admin = db.getSiblingDB('admin');
const authenticated = admin.auth(
  process.env.MONGO_INITDB_ROOT_USERNAME,
  process.env.MONGO_INITDB_ROOT_PASSWORD,
);
if (authenticated !== 1 && authenticated?.ok !== 1) {
  throw new Error('Could not authenticate installer MongoDB admin for role bootstrap');
}

const appDatabaseName = process.env.MONGO_APP_DATABASE;
const applicationDatabase = db.getSiblingDB(appDatabaseName);
const appUser = process.env.MONGO_APP_USERNAME;
const appPassword = process.env.MONGO_APP_PASSWORD;
const migratorUser = process.env.MONGO_MIGRATOR_USERNAME;
const migratorPassword = process.env.MONGO_MIGRATOR_PASSWORD;
if (!migratorUser || !migratorPassword) {
  throw new Error('MONGO_MIGRATOR_USERNAME and MONGO_MIGRATOR_PASSWORD are required for installer role bootstrap');
}

function ensureUser(database, databaseName, user, pwd, roles) {
  const info = database.runCommand({ usersInfo: { user, db: databaseName } });
  const result = info.users && info.users.length
    ? database.runCommand({ updateUser: user, pwd, roles })
    : database.runCommand({ createUser: user, pwd, roles });
  if (result.ok !== 1) throw new Error('Could not initialize MongoDB user');
}

const roleName = 'gurachRuntime';
const privileges = [{
  resource: { db: appDatabaseName, collection: '' },
  actions: ['find', 'insert', 'update', 'remove', 'killCursors', 'listCollections', 'listIndexes', 'collStats', 'dbStats'],
}];
const roleInfo = applicationDatabase.runCommand({ rolesInfo: { role: roleName, db: appDatabaseName } });
const roleResult = roleInfo.roles && roleInfo.roles.length
  ? applicationDatabase.runCommand({ updateRole: roleName, privileges, roles: [] })
  : applicationDatabase.runCommand({ createRole: roleName, privileges, roles: [] });
if (roleResult.ok !== 1) throw new Error('Could not initialize MongoDB runtime role');

ensureUser(applicationDatabase, appDatabaseName, migratorUser, migratorPassword, [
  { role: 'readWrite', db: appDatabaseName },
  { role: 'dbAdmin', db: appDatabaseName },
]);
ensureUser(applicationDatabase, appDatabaseName, appUser, appPassword, [
  { role: roleName, db: appDatabaseName },
]);
