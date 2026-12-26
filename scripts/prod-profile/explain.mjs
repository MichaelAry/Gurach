import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ObjectId } from './lib.mjs'
import { normalizeIdentity, parseArgs, percentile, round, withMongo } from './lib.mjs'

const args = parseArgs(process.argv.slice(2))
const uri = process.env.MONGODB_URI
const manifestPath = path.resolve(args.manifest ?? path.join(process.cwd(), '.local/prod-profile/manifest.json'))
const outputPath = path.resolve(args.output ?? path.join(process.cwd(), '.local/prod-profile/explain.json'))
if (!uri) throw new Error('MONGODB_URI is required')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const projection = (fields) => Object.fromEntries(fields.split(' ').map((field) => [field, 1]))

function collectPlan(plan, stages = [], indexes = []) {
  if (!plan || typeof plan !== 'object') return { stages, indexes }
  if (typeof plan.stage === 'string') stages.push(plan.stage)
  if (typeof plan.indexName === 'string') indexes.push(plan.indexName)
  if (plan.inputStage) collectPlan(plan.inputStage, stages, indexes)
  if (plan.inputStages) for (const stage of plan.inputStages) collectPlan(stage, stages, indexes)
  if (plan.queryPlan) collectPlan(plan.queryPlan, stages, indexes)
  if (plan.winningPlan) collectPlan(plan.winningPlan, stages, indexes)
  if (plan.shards) for (const shard of Object.values(plan.shards)) collectPlan(shard, stages, indexes)
  return { stages, indexes }
}

function aggregateExplainStage(result) {
  let cursor = result
  const outerStages = []
  for (let depth = 0; depth < 12; depth += 1) {
    if (cursor?.stages && Array.isArray(cursor.stages)) {
      outerStages.push(...cursor.stages.map((stage) => Object.keys(stage).filter((key) => key.startsWith('$'))).flat())
      for (const stage of cursor.stages) {
        if (stage.$cursor) return { executionStats: stage.$cursor.executionStats, queryPlanner: stage.$cursor.queryPlanner, outerStages }
      }
    }
    if (cursor?.executionStats || cursor?.queryPlanner) return { executionStats: cursor.executionStats, queryPlanner: cursor.queryPlanner, outerStages }
    break
  }
  return { executionStats: result.executionStats, queryPlanner: result.queryPlanner, outerStages }
}

function summarize(name, result, kind = 'find') {
  const data = kind === 'aggregate' ? aggregateExplainStage(result) : { executionStats: result.executionStats, queryPlanner: result.queryPlanner, outerStages: [] }
  const stats = data.executionStats ?? {}
  const plan = collectPlan(data.queryPlanner)
  const planObject = data.queryPlanner?.winningPlan ?? data.queryPlanner
  const topStages = kind === 'aggregate' && Array.isArray(result.stages) ? result.stages : []
  const finalStage = topStages.at(-1)
  const allStages = [...new Set([...plan.stages, ...data.outerStages])]
  const sortStages = allStages.filter((stage) => ['SORT', 'SORT_KEY_GENERATOR', '$sort'].includes(stage))
  return {
    name,
    returned: kind === 'aggregate' ? (finalStage?.nReturned ?? stats.nReturned ?? null) : (stats.nReturned ?? null),
    executionTimeMillis: kind === 'aggregate' ? Math.max(stats.executionTimeMillis ?? 0, finalStage?.executionTimeMillisEstimate ?? 0) : (stats.executionTimeMillis ?? null),
    docsExamined: stats.totalDocsExamined ?? null,
    keysExamined: stats.totalKeysExamined ?? null,
    indexes: [...new Set(plan.indexes)],
    stages: allStages,
    blockingSort: sortStages.length > 0,
    sort: planObject?.sort ?? data.queryPlanner?.winningPlan?.sort ?? null,
    rejectedPlans: (data.queryPlanner?.rejectedPlans ?? []).length,
  }
}

async function timedExplain(name, kind, run) {
  const result = await run()
  return summarize(name, result, kind)
}

async function main() {
  await withMongo(uri, async (db) => {
    const tracks = db.collection('tracks')
    const comments = db.collection('comments')
    const relations = db.collection('social_relations')
    const users = db.collection('users')
    const notifications = db.collection('notifications')
    const listens = db.collection('accountlistens')
    const favorites = db.collection('accountfavorites')
    const loadUserId = new ObjectId(manifest.loadUser.id)
    const cases = []

    const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const searchTerms = manifest.samples.searchTerms
    for (const [label, term] of Object.entries(searchTerms)) {
      const re = new RegExp(escapeRegex(term), 'i')
      const filter = { lifecycle: 'active', $or: [{ name: re }, { artist: re }, { text: re }] }
      cases.push(await timedExplain(`track-search-${label}`, 'find', () =>
        tracks.find(filter).project(projection('_id name artist audio picture duration listens')).sort({ _id: 1 }).limit(21).explain('executionStats')))
    }
    const nameRe = new RegExp('^Synthetic Track 05', 'i')
    cases.push(await timedExplain('track-search-name-filter', 'find', () =>
      tracks.find({ lifecycle: 'active', name: nameRe }).project(projection('_id name artist audio picture duration listens')).sort({ _id: 1 }).limit(21).explain('executionStats')))

    const blockedRows = await relations.find({ $and: [
      { $or: [{ userLowId: loadUserId }, { userHighId: loadUserId }] },
      { $or: [{ blockedByLow: true }, { blockedByHigh: true }] },
    ] }).project(projection('userLowId userHighId')).toArray()
    const blockedIds = blockedRows.map((row) => row.userLowId.equals(loadUserId) ? row.userHighId : row.userLowId)
    for (const [label, prefix] of Object.entries(manifest.samples.userSearchPrefixes)) {
      const re = new RegExp(`^${escapeRegex(prefix)}`)
      const filter = {
        username: { $regex: re }, disabled: false,
        _id: { $nin: [loadUserId, ...blockedIds] },
      }
      cases.push(await timedExplain(`user-search-${label}`, 'find', () =>
        users.find(filter).project(projection('_id username displayName')).sort({ username: 1, _id: 1 }).limit(21).explain('executionStats')))
    }

    const randomPipeline = [
      { $match: { lifecycle: 'active', audio: { $type: 'string', $ne: '' } } },
      { $sample: { size: 50 } },
      { $project: { _id: 1, name: 1, artist: 1, audio: 1, picture: 1, duration: 1, listens: 1 } },
    ]
    cases.push(await timedExplain('random-tracks', 'aggregate', () => tracks.aggregate(randomPipeline).explain('executionStats')))

    const releasesPipeline = [
      { $match: { lifecycle: 'active', audio: { $type: 'string', $ne: '' } } },
      { $sort: { _id: -1 } },
      { $limit: 21 },
      { $project: { _id: 1, name: 1, artist: 1, audio: 1, picture: 1, duration: 1, listens: 1 } },
    ]
    cases.push(await timedExplain('home-releases', 'aggregate', () => tracks.aggregate(releasesPipeline).explain('executionStats')))

    const popularPipeline = [
      { $match: { listenedAt: { $gte: new Date(Date.now() - 7 * 86400000) } } },
      { $group: { _id: '$trackId', count: { $sum: 1 } } },
      { $lookup: { from: 'tracks', localField: '_id', foreignField: '_id', as: 'track' } },
      { $match: { 'track.lifecycle': 'active', 'track.audio': { $type: 'string', $ne: '' } } },
      { $project: { count: 1, track: { $arrayElemAt: ['$track', 0] } } },
      { $sort: { count: -1, _id: -1 } },
      { $limit: 6 },
    ]
    cases.push(await timedExplain('home-popular', 'aggregate', () => listens.aggregate(popularPipeline).explain('executionStats')))

    const history = await listens.find({ userId: loadUserId }).sort({ listenedAt: -1, _id: -1 }).limit(30).project(projection('trackId')).toArray()
    const favs = await favorites.find({ userId: loadUserId }).sort({ _id: -1 }).limit(30).project(projection('trackId')).toArray()
    const signalIds = [...new Set([...history, ...favs].map((row) => row.trackId))]
    const signalTracks = await tracks.find({ _id: { $in: signalIds }, lifecycle: 'active' }).project(projection('artist')).toArray()
    const artists = [...new Set(signalTracks.flatMap((row) => typeof row.artist === 'string' && row.artist ? [row.artist] : []))]
    const discoveryFilter = {
      lifecycle: 'active', audio: { $type: 'string', $ne: '' }, _id: { $nin: signalIds },
      $or: [{ artistKey: { $in: artists.map(normalizeIdentity) } }, { artist: { $in: artists } }],
    }
    cases.push(await timedExplain('home-discovery', 'find', () =>
      tracks.find(discoveryFilter).project(projection('_id name artist audio picture duration listens')).sort({ _id: -1 }).limit(6).explain('executionStats')))

    const activityRelations = await relations.find({
      $or: [{ userLowId: loadUserId }, { userHighId: loadUserId }],
      status: 'accepted', blockedByLow: false, blockedByHigh: false,
    }).project(projection('userLowId userHighId')).toArray()
    const authorIds = activityRelations.map((row) => row.userLowId.equals(loadUserId) ? row.userHighId : row.userLowId)
    const activityUsers = await users.find({ _id: { $in: authorIds }, disabled: false }).project(projection('username displayName')).toArray()
    const activeAuthors = activityUsers.map((row) => row._id)
    const available = { lifecycle: 'active', audio: { $type: 'string', $ne: '' } }
    const epoch = new Date(0)
    const activityCommentFilter = { authorId: { $in: activeAuthors }, migrationQuarantineId: { $exists: false } }
    cases.push(await timedExplain('home-activity-comments-dated', 'find', () =>
      comments.find({ ...activityCommentFilter, createdAt: { $gte: epoch } })
        .project(projection('_id authorId track_id rating createdAt')).sort({ createdAt: -1, _id: -1 }).limit(50).explain('executionStats')))
    cases.push(await timedExplain('home-activity-comments-legacy', 'find', () =>
      comments.find({ ...activityCommentFilter, createdAt: { $not: { $gte: epoch } } })
        .project(projection('_id authorId track_id rating createdAt')).sort({ _id: -1 }).limit(50).explain('executionStats')))
    const activityOwnedFilter = { ...available, ownerId: { $in: activeAuthors } }
    cases.push(await timedExplain('home-activity-tracks-dated', 'find', () =>
      tracks.find({ ...activityOwnedFilter, publishedAt: { $gte: epoch } })
        .project(projection('_id ownerId publishedAt')).sort({ publishedAt: -1, _id: -1 }).limit(50).explain('executionStats')))
    cases.push(await timedExplain('home-activity-tracks-legacy', 'find', () =>
      tracks.find({ ...activityOwnedFilter, publishedAt: { $not: { $gte: epoch } } })
        .project(projection('_id ownerId publishedAt')).sort({ _id: -1 }).limit(50).explain('executionStats')))
    const sampleCommentTrackIds = [...new Set((await comments.find(activityCommentFilter).project(projection('track_id')).limit(50).toArray()).map((row) => String(row.track_id)))]
    cases.push(await timedExplain('home-activity-comment-tracks-batch', 'find', () =>
      tracks.find({ _id: { $in: sampleCommentTrackIds.map((id) => new ObjectId(id)) }, ...available })
        .project(projection('_id name artist audio picture duration listens')).explain('executionStats')))

    const recipient = loadUserId
    cases.push(await timedExplain('notifications-unread-batch', 'find', () =>
      notifications.find({ recipientId: recipient, readAt: null }).sort({ _id: -1 }).limit(500).explain('executionStats')))
    cases.push(await timedExplain('notifications-list-batch', 'find', () =>
      notifications.find({ recipientId: recipient }).sort({ _id: -1 }).limit(21).explain('executionStats')))
    const unreadRows = await notifications.find({ recipientId: recipient, readAt: null })
      .project(projection('kind actorId recipientId requestId trackId commentId')).limit(500).toArray()
    const actorIds = [...new Map(unreadRows.map((row) => [String(row.actorId), row.actorId])).values()]
    const trackIds = [...new Map(unreadRows.filter((row) => row.trackId).map((row) => [String(row.trackId), row.trackId])).values()]
    const commentIds = [...new Map(unreadRows.filter((row) => row.commentId).map((row) => [String(row.commentId), row.commentId])).values()]
    const relationPairs = [...new Map(actorIds.filter((actorId) => !actorId.equals(recipient)).map((actorId) => {
      const low = String(actorId) < String(recipient) ? actorId : recipient
      const high = String(actorId) < String(recipient) ? recipient : actorId
      return [`${low}:${high}`, { userLowId: low, userHighId: high }]
    })).values()]
    cases.push(await timedExplain('notifications-relations-batch', 'find', () =>
      relations.find({ $or: relationPairs }).project(projection('userLowId userHighId status requestId requesterId recipientId blockedByLow blockedByHigh')).explain('executionStats')))
    cases.push(await timedExplain('notifications-actors-batch', 'find', () =>
      users.find({ _id: { $in: actorIds }, disabled: false }).project(projection('username displayName')).explain('executionStats')))
    cases.push(await timedExplain('notifications-tracks-batch', 'find', () =>
      tracks.find({ _id: { $in: trackIds }, ...available, ownerId: recipient }).project(projection('name')).explain('executionStats')))
    cases.push(await timedExplain('notifications-comments-batch', 'find', () =>
      comments.find({ _id: { $in: commentIds }, migrationQuarantineId: { $exists: false } }).project(projection('track_id authorId')).explain('executionStats')))

    const filteredNotifs = cases.filter((item) => item.executionTimeMillis !== null)
    const summary = {
      generatedAt: new Date().toISOString(),
      database: db.databaseName,
      manifestCounts: manifest.counts,
      cases,
      medianExecutionMs: round(percentile(filteredNotifs.map((item) => item.executionTimeMillis), 0.5)),
      totalReturned: cases.reduce((sum, item) => sum + (item.returned ?? 0), 0),
    }
    await mkdir(path.dirname(outputPath), { recursive: true })
    await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`)
    process.stdout.write(`${JSON.stringify({ outputPath, cases: cases.map(({ name, returned, docsExamined, keysExamined, indexes, blockingSort, executionTimeMillis }) => ({ name, returned, docsExamined, keysExamined, indexes, blockingSort, executionTimeMillis })) }, null, 2)}\n`)
  })
}

await main()
