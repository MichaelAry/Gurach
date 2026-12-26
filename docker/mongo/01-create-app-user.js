const appDatabaseName = process.env.MONGO_APP_DATABASE;
const applicationDatabase = db.getSiblingDB(appDatabaseName);
const appUser = process.env.MONGO_APP_USERNAME;
const appPassword = process.env.MONGO_APP_PASSWORD;
const migratorUser = process.env.MONGO_MIGRATOR_USERNAME;
const migratorPassword = process.env.MONGO_MIGRATOR_PASSWORD;

function ensureUser(database, databaseName, user, pwd, roles) {
  const info = database.runCommand({ usersInfo: { user, db: databaseName } });
  const result = info.users && info.users.length
    ? database.runCommand({ updateUser: user, pwd, roles })
    : database.runCommand({ createUser: user, pwd, roles });
  if (result.ok !== 1) throw new Error('Could not initialize MongoDB user');
}

let appRoles;
if (migratorUser) {
  if (!migratorPassword) throw new Error('MONGO_MIGRATOR_PASSWORD is required with MONGO_MIGRATOR_USERNAME');
  const roleName = 'gurachRuntime';
  const privileges = [{
    resource: { db: appDatabaseName, collection: '' },
    actions: ['find', 'insert', 'update', 'remove', 'killCursors', 'listCollections', 'listIndexes', 'collStats', 'dbStats'],
  }];
  const roleInfo = applicationDatabase.runCommand({ rolesInfo: { role: roleName, db: appDatabaseName } });
  const result = roleInfo.roles && roleInfo.roles.length
    ? applicationDatabase.runCommand({ updateRole: roleName, privileges, roles: [] })
    : applicationDatabase.runCommand({ createRole: roleName, privileges, roles: [] });
  if (result.ok !== 1) throw new Error('Could not initialize MongoDB runtime role');
  appRoles = [{ role: roleName, db: appDatabaseName }];
  ensureUser(applicationDatabase, appDatabaseName, migratorUser, migratorPassword, [
    { role: 'readWrite', db: appDatabaseName },
    { role: 'dbAdmin', db: appDatabaseName },
  ]);
} else {
  // Local developer topology keeps the existing readWrite user for explicit dev init.
  appRoles = [{ role: 'readWrite', db: appDatabaseName }];
}

ensureUser(applicationDatabase, appDatabaseName, appUser, appPassword, appRoles);
