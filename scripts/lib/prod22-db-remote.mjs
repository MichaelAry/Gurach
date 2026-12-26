// Read-only verification helper used by the PROD-22 browser scenario.
// The local wrapper runs this module directly; the external-stand wrapper sends
// the same source through `docker exec` into the API container, where the Mongo
// URI and credentials already live in the container environment.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const packagePath = process.env.PROD22_SERVER_PACKAGE || '/app/package.json';
const { MongoClient, ObjectId } = createRequire(packagePath)('mongodb');

function revive(value) {
  if (Array.isArray(value)) return value.map(revive);
  if (!value || typeof value !== 'object') return value;
  if (typeof value.$oid === 'string' && /^[a-f\d]{24}$/i.test(value.$oid)) return new ObjectId(value.$oid);
  if (typeof value.$date === 'string' || typeof value.$date === 'number') return new Date(value.$date);
  const result = {};
  for (const [key, item] of Object.entries(value)) result[key] = revive(item);
  return result;
}

function clean(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value.toHexString === 'function') return value.toHexString();
  if (Buffer.isBuffer(value)) return { bytes: value.length };
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) result[key] = clean(item);
    return result;
  }
  return String(value);
}

async function main() {
  const raw = readFileSync(0, 'utf8');
  const query = JSON.parse(raw);
  const uri = process.env.PROD22_MONGODB_URI || process.env.MONGODB_URI;
  const database = process.env.PROD22_DATABASE || process.env.MONGO_APP_DATABASE || 'gurach';
  if (!uri) throw new Error('MongoDB URI is not configured for verification');
  const allowed = new Set(['findOne', 'find', 'count', 'counts', 'aggregate', 'insertMany']);
  const requiresCollection = query.op !== 'counts';
  if (!allowed.has(query.op) || (requiresCollection
      && (typeof query.collection !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(query.collection)))) {
    throw new Error('Unsupported verification query');
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const collection = requiresCollection ? client.db(database).collection(query.collection) : null;
    const filter = requiresCollection ? revive(query.filter ?? {}) : {};
    let result;
    if (query.op === 'findOne') {
      const options = {};
      if (query.projection) options.projection = query.projection;
      result = await collection.findOne(filter, options);
    } else if (query.op === 'find') {
      let cursor = collection.find(filter, query.projection ? { projection: query.projection } : {});
      if (query.sort) cursor = cursor.sort(query.sort);
      if (typeof query.skip === 'number') cursor = cursor.skip(query.skip);
      cursor = cursor.limit(typeof query.limit === 'number' ? query.limit : 100);
      result = await cursor.toArray();
    } else if (query.op === 'count') {
      result = await collection.countDocuments(filter);
    } else if (query.op === 'counts') {
      if (!Array.isArray(query.collections) || query.collections.length === 0 || query.collections.length > 50
          || query.collections.some((name) => typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name))) {
        throw new Error('Invalid collection list');
      }
      result = {};
      for (const name of query.collections) result[name] = await client.db(database).collection(name).countDocuments({});
    } else if (query.op === 'insertMany') {
      if (!Array.isArray(query.documents) || query.documents.length > 1000) throw new Error('Invalid seed batch');
      const inserted = await collection.insertMany(revive(query.documents), { ordered: true });
      result = { inserted: Object.keys(inserted.insertedIds).length };
    } else {
      if (!Array.isArray(query.pipeline)) throw new Error('Invalid aggregation pipeline');
      result = await collection.aggregate(revive(query.pipeline)).toArray();
    }
    process.stdout.write(JSON.stringify(clean(result)));
  } catch (error) {
    const code = typeof error?.code === 'number' || typeof error?.code === 'string' ? error.code : error?.name || 'error';
    throw new Error(`Mongo verification failed (${code})`);
  } finally {
    await client.close().catch(() => undefined);
  }
}

await main().catch((error) => {
  const message = String(error?.message ?? 'verification failed')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[REDACTED_MONGODB_URI]')
    .slice(0, 200);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
