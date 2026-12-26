import { createHash, randomBytes, scrypt } from 'node:crypto'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import {
  DATA_COLLECTIONS, fixedUuid, id, mulberry32, normalizeIdentity, parseArgs, requireServer, root, withMongo,
} from './lib.mjs'

const scryptAsync = promisify(scrypt)
const { ObjectId } = requireServer('mongodb')
const sharp = requireServer('sharp')
const args = parseArgs(process.argv.slice(2))
const uri = process.env.MONGODB_URI
const staticDir = path.resolve(args['static-dir'] ?? process.env.STATIC_DIR ?? '')
if (!args['static-dir'] && !process.env.STATIC_DIR) throw new Error('--static-dir (or STATIC_DIR) is required for an isolated disposable media directory')
const relativeStatic = path.relative(root, staticDir)
if (!relativeStatic || (!relativeStatic.startsWith('..') && !path.isAbsolute(relativeStatic) && !relativeStatic.startsWith('.local'))) {
  throw new Error('--static-dir must be outside the repository or under the ignored .local/ profile directory')
}
const manifestPath = path.resolve(args.manifest ?? path.join(root, '.local/prod-profile/manifest.json'))
if (!uri) throw new Error('MONGODB_URI is required')

const COUNTS = {
  users: 500,
  tracks: 2000,
  comments: 5000,
  listens: 12000,
  favorites: 2000,
  playlists: 100,
  playlistTracks: 100,
  notifications: 1000,
  reports: 300,
  queues: 100,
  queueEntries: 100,
  resets: 500,
  findings: 500,
}
const AUDIO_DURATIONS = [5, 10, 15, 20, 30, 45, 60, 90]
const COVER_SPECS = [
  { width: 640, height: 640, rgb: [90, 56, 44] },
  { width: 800, height: 600, rgb: [53, 83, 94] },
  { width: 512, height: 512, rgb: [123, 91, 61] },
  { width: 1024, height: 768, rgb: [62, 74, 101] },
  { width: 600, height: 600, rgb: [101, 74, 67] },
  { width: 768, height: 768, rgb: [76, 94, 79] },
]
const PASSWORD = randomBytes(24).toString('base64url')
const SEED = 20261226

function uuidFromIndex(seedPrefix, index) {
  const hex = createHash('sha256').update(`${seedPrefix}:${index}`).digest('hex')
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function generateAssets() {
  const audioDir = path.join(staticDir, 'audio')
  const pictureDir = path.join(staticDir, 'picture')
  await mkdir(audioDir, { recursive: true })
  await mkdir(pictureDir, { recursive: true })
  const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg'
  const audioKeys = []
  for (let index = 0; index < AUDIO_DURATIONS.length; index += 1) {
    const key = `${fixedUuid(index + 1)}.mp3`
    const destination = path.join(audioDir, key)
    const result = spawnSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `sine=frequency=${220 + index * 55}:duration=${AUDIO_DURATIONS[index]}`,
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2', '-map_metadata', '-1', destination,
    ], { stdio: 'inherit', timeout: 30_000 })
    if (result.status !== 0) throw new Error(`ffmpeg failed for synthetic asset ${index}`)
    audioKeys.push(key)
  }
  const pictureKeys = []
  for (let index = 0; index < COVER_SPECS.length; index += 1) {
    const spec = COVER_SPECS[index]
    const key = `${fixedUuid(index + 101)}.jpg`
    await sharp({
      create: { width: spec.width, height: spec.height, channels: 3, background: { r: spec.rgb[0], g: spec.rgb[1], b: spec.rgb[2] } },
    }).jpeg({ quality: 82 }).toFile(path.join(pictureDir, key))
    pictureKeys.push(key)
  }
  const byteSize = async (directory) => {
    let total = 0
    for (const name of await readdir(directory)) total += (await stat(path.join(directory, name))).size
    return total
  }
  return {
    audioKeys, pictureKeys,
    audioBytes: await byteSize(audioDir),
    pictureBytes: await byteSize(pictureDir),
  }
}

async function hashPassword(password, saltHex) {
  const key = await scryptAsync(password, Buffer.from(saltHex, 'hex'), 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })
  return {
    algorithm: 'scrypt', version: 1, N: 131072, r: 8, p: 1,
    salt: saltHex, hash: Buffer.from(key).toString('hex'),
  }
}

async function insertBatches(collection, documents, batchSize = 400) {
  for (let offset = 0; offset < documents.length; offset += batchSize) {
    const batch = documents.slice(offset, offset + batchSize)
    if (batch.length) await collection.insertMany(batch, { ordered: false })
  }
}

async function main() {
  const now = new Date()
  const assets = args['skip-assets'] ? { audioKeys: AUDIO_DURATIONS.map((_, index) => `${fixedUuid(index + 1)}.mp3`), pictureKeys: COVER_SPECS.map((_, index) => `${fixedUuid(index + 101)}.jpg`), audioBytes: 0, pictureBytes: 0 }
    : await generateAssets()
  const hash = await hashPassword(PASSWORD, '00112233445566778899aabbccddeeff')
  const rand = mulberry32(SEED)

  await withMongo(uri, async (db) => {
    if (args.reset) {
      for (const name of DATA_COLLECTIONS) await db.collection(name).deleteMany({})
    } else {
      const existing = await db.collection('tracks').countDocuments()
      if (existing > 0) throw new Error(`tracks collection is not empty (${existing}); pass --reset for the isolated synthetic database`)
    }

    const users = Array.from({ length: COUNTS.users }, (_, index) => {
      const loadUser = index === 0
      const username = loadUser ? 'loaduser' : `synth_${String(index).padStart(3, '0')}`
      const role = index === 1 || index === 2 ? 'admin' : 'user'
      return {
        _id: id('61', index), username, displayName: loadUser ? 'Load User' : `Synth User ${String(index).padStart(3, '0')}`,
        preferredLocale: index % 2 === 0 ? 'en' : 'ru', role, disabled: false, sessionWriteRevision: 0,
        quotaReady: true, quotaEntries: [], passwordHash: hash,
        createdAt: new Date(now.getTime() - 60 * 86400000), updatedAt: now,
      }
    })
    await insertBatches(db.collection('users'), users)

    const tracks = Array.from({ length: COUNTS.tracks }, (_, index) => {
      const loadUserOwned = index < 20
      const owner = loadUserOwned ? 0 : index < 1000 ? 1 + ((index - 20) % 20) : 21 + ((index - 1000) % 30)
      const audioDuration = AUDIO_DURATIONS[index % AUDIO_DURATIONS.length]
      const name = `Synthetic Track ${String(index).padStart(4, '0')} ${['Signal', 'River', 'Ember', 'Static', 'Field'][index % 5]}`
      const artist = `Artist ${String(index % 37).padStart(2, '0')}`
      const longLyrics = index % 200 === 0
      const text = longLyrics ? `needle ${'lyrics '.repeat(15000)}`.slice(0, 100_000)
        : index % 3 === 0 ? `Synthetic words for track ${index} with rare token needle_${index % 17}` : ''
      return {
        _id: id('62', index), lifecycle: 'active', name, artist, nameKey: normalizeIdentity(name), artistKey: normalizeIdentity(artist),
        album: index % 4 === 0 ? `Album ${index % 83}` : null, genres: index % 2 ? ['synthetic', 'ambient'] : ['synthetic'],
        externalIds: { musicbrainz: null, discogs: null, theAudioDb: null, lastFm: null },
        provenance: { source: 'synthetic-profile', fetchedAt: now.toISOString() },
        audio: assets.audioKeys[index % assets.audioKeys.length], picture: assets.pictureKeys[index % assets.pictureKeys.length],
        text, duration: audioDuration, listens: (index % 20 === 0 ? 5000 : 20) + Math.floor(rand() * 100),
        ownerId: id('61', owner), publishedAt: new Date(now.getTime() - Math.floor(rand() * 60 * 86400000)),
        commentWriteRevision: 0,
      }
    })
    await insertBatches(db.collection('tracks'), tracks)

    const comments = Array.from({ length: COUNTS.comments }, (_, index) => {
      let trackIndex, authorIndex
      if (index < 225) {
        trackIndex = index % 20
        authorIndex = 1 + (index % 20)
      } else {
        trackIndex = index % 5 === 0
          ? 1950 + (index % 20)
          : Math.floor(rand() * COUNTS.tracks)
        authorIndex = index % 100 < 65 ? 1 + (index % 20) : 251 + (index % 200)
      }
      const createdAt = new Date(now.getTime() - Math.floor(rand() * 30 * 86400000))
      return {
        _id: id('63', index), username: users[authorIndex].displayName, text: `synthetic comment ${index} on track ${trackIndex}`,
        track_id: tracks[trackIndex]._id, authorId: id('61', authorIndex), rating: index % 7 === 0 ? 1 + (index % 10) : undefined,
        createdAt, updatedAt: createdAt,
      }
    })
    await insertBatches(db.collection('comments'), comments)

    const relations = new Map()
    const addRelation = (low, high, fields) => {
      const [a, b] = low < high ? [low, high] : [high, low]
      const key = `${a}:${b}`
      if (relations.has(key)) return relations.get(key)
      const row = {
        _id: id('66', relations.size + 1), userLowId: id('61', a), userHighId: id('61', b),
        status: 'none', blockedByLow: false, blockedByHigh: false, revision: 1,
        createdAt: new Date(now.getTime() - 40 * 86400000), updatedAt: now, ...fields,
      }
      relations.set(key, row)
      return row
    }
    for (let user = 0; user < COUNTS.users; user += 1) {
      for (let delta = 1; delta <= 4; delta += 1) {
        const target = (user + delta) % COUNTS.users
        addRelation(user, target, { status: 'accepted', acceptedAt: new Date(now.getTime() - 30 * 86400000) })
      }
    }
    for (let target = 1; target <= 250; target += 1) {
      addRelation(0, target, { status: 'accepted', acceptedAt: new Date(now.getTime() - 20 * 86400000) })
    }
    const requestIds = new Map()
    for (let offset = 0; offset < 25; offset += 1) {
      const actor = 251 + offset
      const requestId = uuidFromIndex('request', offset)
      requestIds.set(actor, requestId)
      addRelation(0, actor, {
        status: 'pending', requestId, requesterId: id('61', actor), recipientId: id('61', 0),
        requestedAt: new Date(now.getTime() - (offset + 1) * 3600000),
      })
    }
    addRelation(0, 300, { status: 'none', blockedByLow: true })
    await insertBatches(db.collection('social_relations'), [...relations.values()])

    const favorites = []
    const favoritePairs = new Set()
    while (favorites.length < COUNTS.favorites) {
      const userId = favorites.length < 30 ? 0 : Math.floor(rand() * COUNTS.users)
      const trackIndex = favorites.length < 30 ? 1950 + favorites.length : Math.floor(rand() * COUNTS.tracks)
      const key = `${userId}:${trackIndex}`
      if (favoritePairs.has(key)) continue
      favoritePairs.add(key)
      favorites.push({ _id: id('67', favorites.length + 1), userId: id('61', userId), trackId: tracks[trackIndex]._id })
    }
    await insertBatches(db.collection('accountfavorites'), favorites)

    const listens = Array.from({ length: COUNTS.listens }, (_, index) => {
      const userId = index % 50 === 0 ? 0 : Math.floor(rand() * COUNTS.users)
      const trackIndex = rand() < 0.4 ? 1950 + (index % 20) : Math.floor(rand() * COUNTS.tracks)
      return {
        _id: id('64', index), userId: id('61', userId), trackId: tracks[trackIndex]._id,
        playbackId: uuidFromIndex('listen', index), listenedAt: new Date(now.getTime() - Math.floor(rand() * 7 * 86400000)),
        resultingListens: index + 1,
      }
    })
    await insertBatches(db.collection('accountlistens'), listens)

    const playlists = Array.from({ length: COUNTS.playlists }, (_, index) => {
      const trackIds = []
      const chosen = new Set()
      for (let slot = 0; slot < COUNTS.playlistTracks; slot += 1) {
        let trackIndex = (index * 17 + slot * 13) % COUNTS.tracks
        while (chosen.has(trackIndex)) trackIndex = (trackIndex + 1) % COUNTS.tracks
        chosen.add(trackIndex)
        trackIds.push(String(tracks[trackIndex]._id))
      }
      const isLink = index % 5 === 0
      const token = createHash('sha256').update(`synthetic-share:${index}`).digest('base64url')
      return {
        _id: id('68', index), ownerId: id('61', index % 100), name: `Synthetic Playlist ${String(index).padStart(3, '0')}`,
        trackIds, visibility: isLink ? 'link' : 'private',
        tokenHash: isLink ? createHash('sha256').update(token).digest('hex') : null,
        revision: 1, createdAt: new Date(now.getTime() - 10 * 86400000), updatedAt: now,
      }
    })
    await insertBatches(db.collection('playlists'), playlists)

    const queues = Array.from({ length: COUNTS.queues }, (_, index) => ({
      _id: id('69', index), userId: id('61', index), revision: 1,
      entries: Array.from({ length: COUNTS.queueEntries }, (_, slot) => {
        const track = tracks[(index * 31 + slot * 7) % COUNTS.tracks]
        return {
          entryId: uuidFromIndex(`queue:${index}`, slot), trackId: track._id, source: 'automatic',
          display: { name: track.name, artist: track.artist },
        }
      }),
      lastMutationId: null, lastMutationHash: null,
      createdAt: new Date(now.getTime() - 5 * 86400000), updatedAt: now,
    }))
    await insertBatches(db.collection('queues'), queues)

    const notifications = []
    for (let index = 0; index < 225; index += 1) {
      const comment = comments[index]
      notifications.push({
        _id: id('65', notifications.length + 1), eventKey: `synthetic:commented:${index}`,
        kind: 'track.commented', recipientId: id('61', 0), actorId: comment.authorId,
        trackId: comment.track_id, commentId: comment._id,
        createdAt: new Date(now.getTime() - (index + 1) * 60000), readAt: null,
      })
    }
    for (let index = 0; index < 250; index += 1) {
      const actor = 1 + (index % 250)
      notifications.push({
        _id: id('65', notifications.length + 1), eventKey: `synthetic:accepted:${index}`,
        kind: 'friend.accepted', recipientId: id('61', 0), actorId: id('61', actor),
        createdAt: new Date(now.getTime() - (index + 300) * 60000), readAt: null,
      })
    }
    for (const [actor, requestId] of requestIds) {
      notifications.push({
        _id: id('65', notifications.length + 1), eventKey: `synthetic:requested:${actor}`,
        kind: 'friend.requested', recipientId: id('61', 0), actorId: id('61', actor), requestId,
        createdAt: new Date(now.getTime() - actor * 60000), readAt: null,
      })
    }
    while (notifications.length < COUNTS.notifications) {
      const index = notifications.length
      const recipient = 1 + (index % 250)
      notifications.push({
        _id: id('65', notifications.length + 1), eventKey: `synthetic:accepted:other:${index}`,
        kind: 'friend.accepted', recipientId: id('61', recipient), actorId: id('61', 0),
        createdAt: new Date(now.getTime() - index * 60000), readAt: index % 2 === 0 ? new Date(now.getTime() - index * 30000) : null,
      })
    }
    await insertBatches(db.collection('notifications'), notifications)

    const reports = []
    const reportPairs = new Set()
    while (reports.length < COUNTS.reports) {
      const index = reports.length
      const trackIndex = Math.floor(rand() * COUNTS.tracks)
      const reporter = 1 + Math.floor(rand() * (COUNTS.users - 1))
      const key = `${trackIndex}:${reporter}`
      if (reportPairs.has(key)) continue
      reportPairs.add(key)
      const removed = index % 4 === 0
      reports.push({
        _id: id('70', index), trackId: tracks[trackIndex]._id, reporterId: id('61', reporter),
        reason: `synthetic report ${index}`, state: removed ? 'removed' : 'open',
        createdAt: new Date(now.getTime() - index * 3600000),
        ...(removed ? { resolvedAt: new Date(now.getTime() - index * 1800000), moderatorId: id('61', 1) } : {}),
      })
    }
    await insertBatches(db.collection('trackreports'), reports)

    const resets = Array.from({ length: COUNTS.resets }, (_, index) => ({
      _id: `${String(id('61', index % COUNTS.users))}:${String(id('62', (index * 7) % COUNTS.tracks))}`,
      resetAt: new Date(now.getTime() - index * 3600000),
    }))
    await insertBatches(db.collection('artworkwearresets'), resets)
    const findings = Array.from({ length: COUNTS.findings }, (_, index) => ({
      _id: `${String(id('61', index % COUNTS.users))}:${String(id('62', (index * 11) % COUNTS.tracks))}`,
      note: index % 3 === 0 ? `synthetic note ${index}` : '',
      stamps: index % 4 === 0 ? ['rediscovered'] : [],
    }))
    await insertBatches(db.collection('musicfindingentries'), findings)
    await insertBatches(db.collection('friend_request_counters'), Array.from({ length: 20 }, (_, index) => ({
      _id: id('71', index), userId: id('61', index + 1), day: '*', count: 1,
    })))
    await insertBatches(db.collection('comment_quarantine'), Array.from({ length: 5 }, (_, index) => ({
      _id: id('72', index + 1), migrationId: 'synthetic-profile', originalId: id('63', 100000 + index),
      reason: 'synthetic-quarantine', beforeImage: { text: `hidden legacy ${index}` }, checksum: createHash('sha256').update(`hidden:${index}`).digest('hex'),
    })))

    const counts = {}
    for (const name of ['users', 'tracks', 'comments', 'social_relations', 'accountfavorites', 'accountlistens', 'playlists', 'queues', 'notifications', 'trackreports', 'artworkwearresets', 'musicfindingentries']) {
      counts[name] = await db.collection(name).countDocuments()
    }
    const manifest = {
      version: 1, seed: SEED, generatedAt: now.toISOString(), database: db.databaseName,
      counts, assets: {
        audioKeys: assets.audioKeys, pictureKeys: assets.pictureKeys,
        audioBytes: assets.audioBytes, pictureBytes: assets.pictureBytes,
      },
      loadUser: { id: String(users[0]._id), username: users[0].username, displayName: users[0].displayName, password: PASSWORD },
      samples: {
        firstTrackIds: tracks.slice(0, 5).map((track) => String(track._id)),
        popularTrackIds: tracks.slice(1950, 1970).map((track) => String(track._id)),
        ownedTrackIds: tracks.slice(0, 20).map((track) => String(track._id)),
        commentTrackIds: tracks.slice(0, 20).map((track) => String(track._id)),
        searchTerms: {
          common: 'Synthetic',
          medium: 'Track 05',
          rare: 'needle_5',
          absent: 'definitely-absent-zzzz',
        },
        userSearchPrefixes: { medium: 'synth_01', common: 'synth_', absent: 'nobody_' },
        queueUserId: String(users[0]._id),
        playlistSharedTokenExample: createHash('sha256').update('synthetic-share:0').digest('base64url'),
      },
      staticDir,
    }
    await mkdir(path.dirname(manifestPath), { recursive: true })
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
    process.stdout.write(`${JSON.stringify({ manifestPath, counts, staticBytes: assets.audioBytes + assets.pictureBytes, sampleTrack: manifest.samples.firstTrackIds[0] }, null, 2)}\n`)
  })
}

await main()
