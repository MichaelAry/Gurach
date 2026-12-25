import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { encodeCursor, encodeScopedCursor } from '../src/common/cursor.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import type { HomeReleasesPage } from '../src/home/home.contract.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

let app: INestApplication;
let db: Db;
const ids = Array.from({ length: 21 }, () => new ObjectId());

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  await app.init();
  db = app.get(getConnectionToken()).db;
  await db.collection('tracks').insertMany(ids.map((_id, index) => ({
    _id,
    name: `Release ${index + 1}`,
    audio: 'fixture.mp3',
    lifecycle: 'active',
  })));
});

afterAll(async () => {
  await db?.collection('tracks').deleteMany({ _id: { $in: ids } });
  await app?.close();
});

it('pages public releases with the cursor issued by the previous page', async () => {
  const api = request(app.getHttpServer());
  const first: HomeReleasesPage = (await api.get('/home/releases').expect(200)).body;
  expect(first.items.map((track) => track._id)).toEqual(ids.slice(1).reverse().map(String));
  expect(first.nextCursor).toBeTruthy();

  const second: HomeReleasesPage = (await api.get('/home/releases').query({ cursor: first.nextCursor }).expect(200)).body;
  expect(second.items.map((track) => track._id)).toEqual([String(ids[0])]);
  expect(second.nextCursor).toBeNull();

  const after = String(ids[1]);
  const wrongList = encodeScopedCursor({ after, scope: '0'.repeat(64) });
  await api.get('/home/releases').query({ cursor: wrongList }).expect(400);
  await api.get('/home/releases').query({ cursor: encodeCursor({ after }) }).expect(400);
});
