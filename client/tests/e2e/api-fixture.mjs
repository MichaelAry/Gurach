import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const port = Number(process.env.FIXTURE_API_PORT ?? 5300);
const total = 121;
const accountLocales = new Map();
const musicFindings = new Map();
const tracks = Array.from({ length: total }, (_, index) => {
  const number = index + 1;
  return {
    _id: number.toString(16).padStart(24, '0'),
    name: `Track ${number}`,
    // A discovery candidate outside the first releases page.
    artist: number === 81 ? 'Artist 1' : `Artist ${number}`,
    audio: `http://127.0.0.1:${port}/static/audio/track-${number}.mp3`,
    picture: null,
    duration: 180,
    listens: 0,
  };
});
const commentsByTrack = new Map([
  [tracks[0]._id, Array.from({ length: 45 }, (_, index) => ({
    _id: (index + 1).toString(16).padStart(24, '0'),
    trackId: tracks[0]._id,
    authorId: null,
    username: `Listener ${index + 1}`,
    text: index === 0 ? 'Comment with unknown date' : `Comment ${index + 1}`,
    rating: index % 2 === 0 ? 8 : null,
    createdAt: index === 0 ? null : new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  }))],
  [tracks[2]._id, []],
]);
let failFirstNextCommentPage = true;
const sessions = new Map();
const mfaChallenges = new Map();
const fixtureTotpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const uploadJobs = new Map();
const accountFavorites = new Map();
const accountQueues = new Map();
const accountHistory = new Map();
const accountPlaybacks = new Map();
const artworkWearResets = new Map();

const metadataArtwork = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64');
const publishedArtwork = new Map();
const metadataRecording = '10000000-0000-4000-8000-000000000001';
const metadataReleases = ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'];
const metadataCandidates = metadataReleases.map((releaseMbid, index) => ({
  name: 'Northbound', artist: 'Catalog Artist', version: null, durationMs: 180_000, recordingMbid: metadataRecording,
  releaseMbid, album: index === 0 ? 'Original Release' : 'Deluxe Release', year: 2020 + index, edition: null, confidence: 0.98,
  sources: ['musicbrainz'],
}));

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges');
  const fixtureUser = { id: '000000000000000000000001', username: 'fixture_user', displayName: 'Пользователь теста', role: 'user', mfaEnabled: false };
  const secondUser = { ...fixtureUser, id: '000000000000000000000002', username: 'fixture_other', displayName: 'Другой пользователь' };
  const mfaUser = { ...fixtureUser, id: '000000000000000000000003', username: 'fixture_mfa', displayName: 'Пользователь с MFA', role: 'admin', mfaEnabled: true };
  const token = request.headers.authorization?.replace(/^Bearer /, '');
  // Fixed sessions support direct-cookie upload tests; browser logins get isolated state.
  const rawSessionUser = token === 'a'.repeat(43) ? fixtureUser : token === 'b'.repeat(43) ? secondUser : sessions.get(token) ?? null;
  const sessionUser = rawSessionUser ? { ...rawSessionUser, preferredLocale: accountLocales.get(rawSessionUser.id) } : null;
  const accountKey = sessionUser ? `${sessionUser.id}:${token}` : null;
  // Dedicated favorites accounts get isolated data that survives a new login token.
  const favoritesKey = sessionUser?.username.startsWith('fav_') ? sessionUser.id : accountKey;
  if (request.method === 'GET' && ['/home/releases', '/home/popular', '/home/discovery', '/home/activity', '/friends', '/friends/summary', '/friends/requests', '/friends/blocks'].includes(url.pathname)) {
    const personal = !['/home/releases', '/home/popular'].includes(url.pathname);
    if (personal && !sessionUser) { response.writeHead(401); response.end(); return; }
    response.setHeader('content-type', 'application/json');
    response.setHeader('Cache-Control', personal ? 'private, no-store' : 'no-store');
    if (url.pathname === '/home/releases') {
      const scope = createHash('sha256').update('home:releases').digest('hex');
      let offset = 0;
      try {
        if ([...url.searchParams.keys()].some((key) => key !== 'cursor') || url.searchParams.getAll('cursor').length > 1) throw new Error();
        if (url.searchParams.has('cursor')) {
          const cursor = url.searchParams.get('cursor');
          const bytes = Buffer.from(cursor, 'base64url');
          const value = JSON.parse(bytes.toString('utf8'));
          if (cursor.length > 512 || bytes.toString('base64url') !== cursor || Object.keys(value).length !== 3 || value.v !== 2 || value.scope !== scope || !/^[a-f0-9]{24}$/.test(value.after)) throw new Error();
          offset = tracks.findIndex((track) => track._id === value.after) + 1;
          if (!offset) throw new Error();
        }
      } catch {
        response.writeHead(400);
        response.end(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Invalid releases cursor', requestId: 'fixture-home' } })); return;
      }
      const items = tracks.slice(offset, offset + 20);
      const nextCursor = offset + 20 < tracks.length ? Buffer.from(JSON.stringify({ v: 2, after: items.at(-1)._id, scope })).toString('base64url') : null;
      response.end(JSON.stringify({ items, nextCursor })); return;
    }
    if (url.pathname === '/home/popular') {
      response.end(JSON.stringify({ items: tracks.slice(0, 5) })); return;
    }
    if (url.pathname === '/home/discovery') {
      const history = accountHistory.get(accountKey) ?? (sessionUser.id === fixtureUser.id ? [{ trackId: tracks[0]._id }] : []);
      const favorites = (accountFavorites.get(favoritesKey) ?? []).slice(0, 30);
      const signalIds = new Set([...history.slice(0, 30).map((item) => item.trackId), ...favorites]);
      const artists = new Set(tracks.filter((track) => signalIds.has(track._id)).map((track) => track.artist).filter(Boolean));
      const candidates = tracks.filter((track) => !signalIds.has(track._id) && artists.has(track.artist)).slice(0, 6);
      response.end(JSON.stringify({ items: candidates, basis: candidates.length ? 'artists' : artists.size ? 'no-matches' : 'no-signal' })); return;
    }
    if (url.pathname === '/friends/summary') {
      response.end(JSON.stringify({ friendsCount: 0, incomingRequestsCount: 0, outgoingRequestsCount: 0, blockedUsersCount: 0 })); return;
    }
    // Both accounts start without friendships, requests, blocks or friend activity.
    response.end(JSON.stringify({ items: [], nextCursor: null })); return;
  }
  if (url.pathname.startsWith('/account/')) {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.setHeader('content-type', 'application/json');
    response.setHeader('Cache-Control', 'private, no-store');
    if (url.pathname === '/account/preferences') {
      if (request.method === 'GET') { response.end(JSON.stringify({ preferredLocale: accountLocales.get(sessionUser.id) ?? null })); return; }
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const value = JSON.parse(body);
        if (!['en', 'ru'].includes(value.preferredLocale)) { response.writeHead(400); response.end('{}'); return; }
        if (!value.initialize || !accountLocales.has(sessionUser.id)) accountLocales.set(sessionUser.id, value.preferredLocale);
        response.end(JSON.stringify({ preferredLocale: accountLocales.get(sessionUser.id) }));
      }); return;
    }
    const ownUploads = tracks.filter((track) => track.ownerId === sessionUser.id).reverse();
    const uploads = sessionUser.id === fixtureUser.id ? [...ownUploads, ...tracks.slice(0, 21)] : ownUploads;
    if (!accountHistory.has(accountKey)) accountHistory.set(accountKey, sessionUser.id === fixtureUser.id ? [
      { id: 'history-1', trackId: tracks[0]._id, listenedAt: '2026-01-02T12:00:00.000Z', track: tracks[0] },
      { id: 'history-2', trackId: 'f'.repeat(24), listenedAt: '2026-01-01T12:00:00.000Z', track: null },
    ] : []);
    const history = accountHistory.get(accountKey);
    if (!accountFavorites.has(favoritesKey)) accountFavorites.set(favoritesKey, []);
    const favorites = accountFavorites.get(favoritesKey);
    if (url.pathname === '/account/favorite-ids' && request.method === 'GET') {
      response.end(JSON.stringify(favorites)); return;
    }
    if (url.pathname.startsWith('/account/favorites/') && ['PUT', 'DELETE'].includes(request.method)) {
      const id = url.pathname.split('/').at(-1), index = favorites.indexOf(id);
      if (request.method === 'PUT' && index < 0) favorites.unshift(id);
      if (request.method === 'DELETE' && index >= 0) favorites.splice(index, 1);
      response.end('{}'); return;
    }
    if (url.pathname === '/account/statistics' && request.method === 'GET') {
      response.end(JSON.stringify({ uploadedTracks: uploads.length, totalListens: history.length, uniqueTracks: new Set(history.map((item) => item.trackId)).size,
        receivedListens: uploads.reduce((sum, track) => sum + track.listens, 0), comments: sessionUser.id === fixtureUser.id ? 3 : 0 })); return;
    }
    if (['/account/uploads', '/account/history', '/account/favorites'].includes(url.pathname) && request.method === 'GET') {
      const rows = url.pathname.endsWith('favorites') ? favorites.map((id) => tracks.find((track) => track._id === id)).filter(Boolean) : url.pathname.endsWith('uploads') ? uploads : history;
      const offset = Number(url.searchParams.get('cursor') ?? 0), count = Number(url.searchParams.get('count') ?? 20);
      response.end(JSON.stringify({ items: rows.slice(offset, offset + count), nextCursor: offset + count < rows.length ? String(offset + count) : null })); return;
    }
    const findingPath = /^\/account\/music-findings\/([a-f\d]{24})\/([a-f\d]{24})$/.exec(url.pathname);
    if (findingPath && ['GET', 'PUT'].includes(request.method)) {
      const [, viewerId, trackId] = findingPath;
      if (viewerId !== sessionUser.id) { response.writeHead(403); response.end('{}'); return; }
      if (!tracks.some(track => track._id === trackId)) { response.writeHead(404); response.end('{}'); return; }
      const key = `${viewerId}:${trackId}`;
      if (request.method === 'GET') {
        response.end(JSON.stringify(musicFindings.get(key) ?? { note: '', stamps: [] })); return;
      }
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const { note, stamps } = JSON.parse(body);
        const value = { note: note.trim(), stamps };
        if (value.note || stamps.length) musicFindings.set(key, value);
        else musicFindings.delete(key);
        response.end(JSON.stringify(value));
      });
      return;
    }
    const wearTrack = /^\/account\/artwork-wear\/([a-f\d]{24})$/.exec(url.pathname)?.[1];
    if (wearTrack && ['GET', 'PUT'].includes(request.method)) {
      if (!tracks.some(track => track._id === wearTrack)) { response.writeHead(404); response.end(); return; }
      const key = `${accountKey}:${wearTrack}`;
      if (request.method === 'PUT') artworkWearResets.set(key, new Date().toISOString());
      const since = artworkWearResets.get(key) ?? '';
      response.end(JSON.stringify({ count: history.filter(row => row.trackId === wearTrack && row.listenedAt > since).length }));
      return;
    }
    if (url.pathname === '/account/listens' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        const event = JSON.parse(body), key = `${accountKey}:${event.playbackId}`;
        if (!accountPlaybacks.has(key)) {
          const track = tracks.find((item) => item._id === event.trackId);
          if (!track) { response.writeHead(404); response.end(); return; }
          track.listens++;
          history.unshift({ id: key, trackId: track._id, listenedAt: new Date().toISOString(), track });
          accountPlaybacks.set(key, track.listens);
        }
        response.end(JSON.stringify({ listens: accountPlaybacks.get(key) }));
      }); return;
    }
    response.writeHead(404); response.end(); return;
  }
  if (url.pathname === '/tracks/random' && request.method === 'GET') {
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(tracks.slice(0, 50))); return;
  }
  if (url.pathname === '/tracks/resolve' && request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const ids = JSON.parse(body).ids;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ items: ids.map((trackId) => {
        const track = tracks.find((item) => item._id === trackId) ?? null;
        return { trackId, track, availability: track ? 'playable' : 'unavailable', reason: track ? null : 'deleted' };
      }) }));
    });
    return;
  }
  if (url.pathname === '/queue' && ['GET', 'PUT'].includes(request.method)) {
    response.setHeader('Cache-Control', 'private, no-store');
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.setHeader('Content-Type', 'application/json');
    const fail = (status, code, message) => {
      response.writeHead(status);
      response.end(JSON.stringify({ error: { code, message, requestId: 'fixture-queue' } }));
    };
    if (request.method === 'GET') {
      if (!accountQueues.has(accountKey)) {
        // A small, deterministic sample keeps browser playback scenarios reproducible.
        const entries = [tracks[0], tracks[2], tracks[1]].filter((track) => track.audio).map((track) => ({
          entryId: randomUUID(), trackId: track._id, source: 'automatic',
          display: { name: track.name, artist: track.artist }, track, availability: 'playable', reason: null,
        }));
        accountQueues.set(accountKey, { snapshot: { revision: 1, capacity: 100, entries, updatedAt: new Date().toISOString() } });
      }
      response.end(JSON.stringify(accountQueues.get(accountKey).snapshot));
      return;
    }

    void readJson(request).then((input) => {
      if (Array.isArray(input?.entries) && input.entries.length > 100) return fail(400, 'QUEUE_FULL', 'Queue capacity exceeded');
      const { expectedRevision, mutationId, entries: requested } = input ?? {};
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof mutationId !== 'string' || !Array.isArray(requested) ||
        requested.some((entry) => typeof entry?.entryId !== 'string' || typeof entry.trackId !== 'string')) {
        return fail(400, 'QUEUE_ENTRY_INVALID', 'Invalid queue write');
      }
      const normalized = requested.map(({ entryId, trackId, source }) => ({ entryId: entryId.toLowerCase(), trackId: trackId.toLowerCase(), source }));
      if (new Set(normalized.map(({ entryId }) => entryId)).size !== normalized.length) {
        return fail(400, 'QUEUE_ENTRY_INVALID', 'Duplicate queue entry identity');
      }
      const id = mutationId.toLowerCase();
      const payload = JSON.stringify({ expectedRevision, entries: normalized });
      const old = accountQueues.get(accountKey);
      if (old?.mutationId === id) {
        if (old.payload !== payload) return fail(400, 'QUEUE_ENTRY_INVALID', 'Mutation identity reused with different content');
        response.end(JSON.stringify(old.snapshot));
        return;
      }
      if ((old?.snapshot.revision ?? 0) !== expectedRevision || expectedRevision >= Number.MAX_SAFE_INTEGER) {
        return fail(409, 'QUEUE_CONFLICT', 'Queue revision changed');
      }
      const previous = new Map((old?.snapshot.entries ?? []).map((entry) => [entry.entryId, entry]));
      const entries = [];
      for (const entry of normalized) {
        const retained = previous.get(entry.entryId);
        if (retained && retained.trackId !== entry.trackId) return fail(400, 'QUEUE_ENTRY_INVALID', 'Entry track identity is immutable');
        const track = tracks.find((item) => item._id === entry.trackId) ?? null;
        if (!retained && !track?.audio) return fail(400, 'TRACK_UNAVAILABLE', 'Track is unavailable');
        entries.push({
          ...entry, source: entry.source ?? retained?.source ?? 'manual',
          display: retained?.display ?? { name: track.name, artist: track.artist }, track,
          availability: track?.audio ? 'playable' : 'unavailable', reason: track?.audio ? null : track ? 'missing-audio' : 'deleted',
        });
      }
      const snapshot = { revision: expectedRevision + 1, capacity: 100, entries, updatedAt: new Date().toISOString() };
      accountQueues.set(accountKey, { snapshot, mutationId: id, payload });
      response.end(JSON.stringify(snapshot));
    }, () => {
      fail(400, 'QUEUE_ENTRY_INVALID', 'Invalid JSON body');
    });
    return;
  }
  if (url.pathname === '/auth/login' && request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const value = JSON.parse(body);
      const favoritesId = /^fav_([a-f\d]{24})$/.exec(value.username)?.[1];
      if ((!favoritesId && !['fixture_user', 'fixture_other', 'fixture_mfa'].includes(value.username)) || value.password !== 'fixture password long') {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid credentials', requestId: 'fixture' } }));
        return;
      }
      if (value.username === 'fixture_mfa') {
        const challengeToken = randomBytes(32).toString('base64url');
        mfaChallenges.set(challengeToken, { ...mfaUser });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ mfaRequired: true, challengeToken, expiresAt: new Date(Date.now() + 300000).toISOString() }));
        return;
      }
      const token = randomBytes(32).toString('base64url');
      const user = favoritesId ? { ...fixtureUser, id: favoritesId, username: value.username } : { ...(value.username === 'fixture_user' ? fixtureUser : secondUser), mfaEnabled: false };
      sessions.set(token, user);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ token, user, expiresAt: new Date(Date.now() + 600000).toISOString() }));
    });
    return;
  }
  if (url.pathname === '/auth/mfa/verify' && request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      let value;
      try { value = JSON.parse(body); } catch { response.writeHead(400); response.end(); return; }
      const user = mfaChallenges.get(value.challengeToken);
      if (!user || !['123456', 'RECOVERY-FIXTURE'].includes(String(value.code).trim().toUpperCase())) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid verification code', requestId: 'fixture' } }));
        return;
      }
      mfaChallenges.delete(value.challengeToken);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, user);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ token, user, expiresAt: new Date(Date.now() + 600000).toISOString() }));
    });
    return;
  }
  if (url.pathname === '/auth/me') {
    response.writeHead(sessionUser ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify(sessionUser ? { user: sessionUser, expiresAt: new Date(Date.now() + 600000).toISOString() } : { error: { code: 'UNAUTHORIZED', message: 'Invalid session', requestId: 'fixture' } }));
    return;
  }
  if (url.pathname === '/auth/logout' || url.pathname === '/auth/logout-all') {
    if (token && sessions.has(token)) sessions.delete(token);
    response.writeHead(204); response.end(); return;
  }
  if (url.pathname === '/auth/sessions' && request.method === 'GET') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ sessions: [{ id: '0000000000000000000000aa', createdAt: new Date(Date.now() - 60000).toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString(), current: true }] }));
    return;
  }
  if (/^\/auth\/sessions\/[a-f\d]{24}$/i.test(url.pathname) && request.method === 'DELETE') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.writeHead(204); response.end(); return;
  }
  if (url.pathname === '/auth/confirm' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      let value;
      try { value = JSON.parse(body); } catch { response.writeHead(400); response.end(); return; }
      if (sessionUser.role !== 'admin' || !sessionUser.mfaEnabled || value.password !== 'fixture password long'
        || !['123456', 'RECOVERY-FIXTURE'].includes(String(value.code ?? '').trim().toUpperCase())) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid confirmation', requestId: 'fixture' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ confirmationToken: 'c'.repeat(43), expiresAt: new Date(Date.now() + 300000).toISOString() }));
    });
    return;
  }
  if (url.pathname === '/auth/mfa/setup' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ secret: fixtureTotpSecret, otpauthUri: `otpauth://totp/Gurach:fixture?secret=${fixtureTotpSecret}&issuer=Gurach`, expiresAt: new Date(Date.now() + 600000).toISOString() }));
    return;
  }
  if (url.pathname === '/auth/mfa/enable' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    const stored = token ? sessions.get(token) : null;
    if (stored) stored.mfaEnabled = true;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ mfaEnabled: true, recoveryCodes: Array.from({ length: 10 }, (_, index) => `ABCD-EF01-2345-${String(index).padStart(4, '0')}`) }));
    return;
  }
  if (url.pathname === '/auth/mfa/recovery-codes' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ recoveryCodes: Array.from({ length: 10 }, (_, index) => `FFFF-EEEE-0000-${String(index).padStart(4, '0')}`) }));
    return;
  }
  if (url.pathname === '/auth/mfa/disable' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    const stored = token ? sessions.get(token) : null;
    if (stored) stored.mfaEnabled = false;
    response.writeHead(204); response.end(); return;
  }
  if (url.pathname === '/auth/password' && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    response.writeHead(204); response.end(); return;
  }
  if (url.pathname.startsWith('/auth/recovery/') && request.method === 'POST') {
    if (url.pathname === '/auth/recovery/request') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'If eligible, instructions will be sent to the confirmed channel.' }));
    } else if (url.pathname === '/auth/recovery/channel') {
      if (!sessionUser) { response.writeHead(401); response.end(); return; }
      response.writeHead(204); response.end();
    } else { response.writeHead(204); response.end(); }
    return;
  }
  if (url.pathname === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"status":"ok"}');
    return;
  }
  const artworkMatch = /^\/metadata\/artwork\/([0-9a-f-]+)$/.exec(url.pathname);
  if (artworkMatch && request.method === 'GET') {
    response.writeHead(!sessionUser ? 401 : artworkMatch[1] === metadataReleases[1] ? 200 : 404,
      { 'content-type': 'image/png' });
    response.end(sessionUser && artworkMatch[1] === metadataReleases[1] ? metadataArtwork : undefined);
    return;
  }
  if (['/metadata/search', '/metadata/details'].includes(url.pathname) && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    void readJson(request).then((body) => {
      const candidate = metadataCandidates.find((item) => item.releaseMbid === body.releaseMbid && item.recordingMbid === body.recordingMbid);
      if (url.pathname.endsWith('/details') && !candidate) { response.writeHead(400); response.end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(url.pathname.endsWith('/search')
        ? { candidates: body.name === 'Northbound' ? metadataCandidates : [], recommendedIndex: null }
        : {
          ...candidate,
          artworkUrl: `/api/metadata/artwork/${candidate.releaseMbid}`,
          sourceStatuses: { musicbrainz: 'available', lastfm: 'disabled' },
          genreEvidence: [
            { genre: 'Ambient', rawTag: 'ambient', source: 'musicbrainz', scope: 'recording', confidence: 0.9 },
            { genre: 'Dub techno', rawTag: 'dub techno', source: 'musicbrainz', scope: 'recording', confidence: 0.9 },
          ],
        }));
    }).catch(() => { response.writeHead(400); response.end(); });
    return;
  }
  const publishedImage = publishedArtwork.get(url.pathname);
  if (publishedImage) {
    response.writeHead(200, { 'content-type': publishedImage.type });
    response.end(publishedImage.bytes);
    return;
  }
  if (['/tracks', '/tracks/uploads'].includes(url.pathname) && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      try {
        const form = await new Response(Buffer.concat(chunks), {
          headers: { 'content-type': request.headers['content-type'] },
        }).formData();
        if (!form.get('name') || !form.get('audio') || !form.get('picture')) {
          response.writeHead(400); response.end(); return;
        }
        const catalog = JSON.parse(form.get('catalogMetadata') ?? '{}');
        const picture = form.get('picture');
        const imagePath = `/static/picture/${randomUUID()}.png`;
        publishedArtwork.set(imagePath, { type: picture.type, bytes: Buffer.from(await picture.arrayBuffer()) });
        const track = {
          _id: (total + tracks.length + 1).toString(16).padStart(24, '0'),
          name: String(form.get('name')), artist: String(form.get('artist') ?? ''),
          lyrics: String(form.get('text') ?? ''), ownerId: sessionUser.id,
          audio: tracks[0].audio, picture: `http://127.0.0.1:${port}${imagePath}`, duration: 20, listens: 0,
          album: catalog.album || null, genres: catalog.genres ?? [], externalIds: catalog.externalIds,
          provenance: { albumSource: catalog.albumSource, pictureSource: catalog.pictureSource, genreEvidence: catalog.genreEvidence },
        };
        if (url.pathname === '/tracks/uploads') {
          const operationId = randomUUID();
          uploadJobs.set(operationId, { track, ownerId: sessionUser.id, polls: 0 });
          response.writeHead(202, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ operationId, trackId: track._id, status: 'queued' }));
        } else {
          tracks.push(track);
          response.writeHead(201, { 'content-type': 'application/json' });
          response.end(JSON.stringify(track));
        }
      } catch {
        response.writeHead(400); response.end();
      }
    });
    return;
  }
  const uploadMatch = /^\/tracks\/uploads\/([a-f0-9-]{36})$/i.exec(url.pathname);
  if (uploadMatch && request.method === 'GET') {
    const job = uploadJobs.get(uploadMatch[1]);
    if (!sessionUser || job?.ownerId !== sessionUser.id) { response.writeHead(404); response.end(); return; }
    job.polls += 1;
    if (job.polls === 2) tracks.push(job.track);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ operationId: uploadMatch[1], trackId: job.track._id, status: job.polls < 2 ? 'processing' : 'published' }));
    return;
  }
  if (['/tracks', '/tracks/search'].includes(url.pathname) && request.method === 'GET') {
    const count = Number(url.searchParams.get('count') ?? 20);
    const offset = Number(url.searchParams.get('cursor') ?? 0);
    const searching = url.pathname === '/tracks/search';
    const query = url.searchParams.get('nameOrArtist')?.trim().toLowerCase();
    if (!Number.isSafeInteger(count) || count < 1 || count > 100 || !Number.isSafeInteger(offset) || offset < 0 || (searching && !query)) {
      response.writeHead(400);
      response.end();
      return;
    }
    const matches = searching ? tracks.filter((track) =>
      track.name.toLowerCase().includes(query) || track.artist?.toLowerCase().includes(query)) : tracks;
    const end = Math.min(offset + count, matches.length);
    const body = JSON.stringify({
      items: matches.slice(offset, end),
      nextCursor: end < matches.length ? String(end) : null,
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(body);
    return;
  }
  const moderationMatch = /^\/tracks\/([a-f\d]{24})\/unpublish$/i.exec(url.pathname);
  if (moderationMatch && request.method === 'POST') {
    if (!sessionUser) { response.writeHead(401); response.end(); return; }
    if (sessionUser.role !== 'admin' || !sessionUser.mfaEnabled) { response.writeHead(403); response.end(); return; }
    if (request.headers['x-gurach-confirm'] !== 'c'.repeat(43)) { response.writeHead(403, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Fresh confirmation required', requestId: 'fixture' } })); return; }
    void readJson(request).then((body) => {
      if (!body || typeof body.reason !== 'string' || !body.reason.trim()) { response.writeHead(400); response.end(); return; }
      response.writeHead(202, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ _id: moderationMatch[1], operationId: randomUUID(), status: 'accepted' }));
    }).catch(() => { response.writeHead(400); response.end(); });
    return;
  }
  const trackMatch = /^\/tracks\/([a-f\d]{24})$/i.exec(url.pathname);
  if (trackMatch && request.method === 'PATCH') {
    const track = tracks.find((item) => item._id === trackMatch[1]);
    if (!sessionUser || track?.ownerId !== sessionUser.id) { response.writeHead(403); response.end(); return; }
    void readJson(request).then(({ name, artist, text, album, genres }) => {
      if (name !== undefined) track.name = name;
      if (artist !== undefined) track.artist = artist;
      if (text !== undefined) track.lyrics = text;
      if (album !== undefined) track.album = album || null;
      if (genres !== undefined) track.genres = genres;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(track));
    }).catch(() => { response.writeHead(400); response.end(); });
    return;
  }
  if (trackMatch && request.method === 'GET') {
    const track = tracks.find((item) => item._id.toLowerCase() === trackMatch[1].toLowerCase());
    if (!track) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Track not found', requestId: 'fixture' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    const archiveFixture = track.name === 'Track 19' ? {
      ownerId: fixtureUser.id, publishedAt: '2026-01-02T12:00:00.000Z', album: 'Winter archive',
      picture: `http://127.0.0.1:${port}/static/picture/missing-cover.png`,
    } : {};
    response.end(JSON.stringify({ ...track, album: track.album ?? null, genres: track.genres ?? [], lyrics: track.lyrics ?? null, ownerId: track.ownerId ?? null, ...archiveFixture }));
    return;
  }
  const commentsMatch = /^\/tracks\/([a-f\d]{24})\/comments$/i.exec(url.pathname);
  if (commentsMatch && request.method === 'GET') {
    if (commentsMatch[1] === tracks[1]._id) {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Fixture unavailable', requestId: 'fixture' } }));
      return;
    }
    const all = commentsByTrack.get(commentsMatch[1]) ?? [];
    const count = Number(url.searchParams.get('count') ?? 20);
    const offset = Number(url.searchParams.get('cursor') ?? 0);
    if (commentsMatch[1] === tracks[0]._id && offset === 20 && failFirstNextCommentPage) {
      failFirstNextCommentPage = false;
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Temporary fixture failure', requestId: 'fixture' } }));
      return;
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      response.writeHead(400);
      response.end();
      return;
    }
    const end = Math.min(offset + count, all.length);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: all.slice(offset, end), nextCursor: end < all.length ? String(end) : null }));
    return;
  }
  if (/^\/tracks\/[a-f\d]{24}\/listen$/i.test(url.pathname) && request.method === 'POST') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ listens: 1 }));
    return;
  }
  if (/^\/static\/audio\/track-\d+\.mp3$/.test(url.pathname)) {
    if (url.searchParams.has('download')) {
      const track = tracks.find(({ _id, audio }) => _id === url.searchParams.get('download') && new URL(audio).pathname === url.pathname);
      if (!track) { response.writeHead(404).end(); return; }
      // Simulate a media origin that returns inline audio even for a download request.
      response.setHeader('Content-Disposition', 'inline');
    }
    const samples = 8000 * (url.pathname.endsWith('/track-121.mp3') ? 180 : 20);
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    response.setHeader('Accept-Ranges', 'bytes');
    if (start >= wav.length || end < start) {
      response.writeHead(416, { 'Content-Range': `bytes */${wav.length}` }); response.end(); return;
    }
    if (range) response.setHeader('Content-Range', `bytes ${start}-${end}/${wav.length}`);
    response.writeHead(range ? 206 : 200, { 'content-type': 'audio/wav', 'content-length': end - start + 1 });
    response.end(wav.subarray(start, end + 1));
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(port, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
