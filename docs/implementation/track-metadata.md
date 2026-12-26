# Track metadata editing

[UpdateTrackDto](../../server/src/track/dto/update-track.dto.ts) accepts `name`, `artist`, `text`, `album` and `genres` on `PATCH /tracks/:id`. Omitted values stay unchanged. Empty strings clear artist, lyrics or album. An empty genre list clears genres. The album is limited to 200 characters and genres to 16 entries of up to 80 characters. See the [catalogue workflow](../design/track-metadata-autofill.md) for field provenance and release selection.
Names and artists use the same trim rules and comparison normalizer as upload.
Only an owner or administrator can edit an active track. Display fields and
identity keys commit together with a `track.updated` cache event. Unique-index
races return the same `TRACK_DUPLICATE` / 409 envelope as upload. Media,
fingerprints, uploader, IDs, and counters are never included in the update.

## Cache invalidation convention (including task 17)

`client/lib/server/track-cache.ts` is the shared invalidation entry point for
successful browser writes and authenticated durable cache-event callbacks.
It immediately expires `tracks` and `track:<lowercase-id>`. Deletion additionally
expires `track-comments:<id>`. Updates use a unique `<UUID-v4>:updated` event ID,
so every committed edit can retry delivery independently after a lost response.
Each configured Next replica has an independent delivery slot in the durable
`cacheevents` outbox; see [cache consistency](cache-consistency.md).

Public home releases and popular data share the `tracks` cache tag with the
catalogue. The same helper therefore expires home data on publication, edits,
and deletion, including durable-event retries. Personal home/account data stay
outside shared caches. The account editor
updates the saved row locally and refreshes the Next router after success.

## Review on 2026-12-23

The local track archive renders the album as a definition list. The original upload test still searches for a single text node. The [assessment](../execution/acceptance-report.md#диагностика) describes the diagnostic rerun and GUR-10. Client lint and build now pass in the working snapshot. See GUR-02 for the separate build failure on the remote branch.

## Original validation

- Server unit tests: 117/117; client unit tests: 136/136.
- Both typechecks, server lint/build, lint of changed client sources and generated
  contract consistency checks pass. Existing account Playwright smoke: 2/2.
- Mongo integration: 56/58, with the same two failures reproduced on the starting
  `origin/main`: queue initialization expects an empty queue despite automatic
  entries, and the revoked-session test receives 429 instead of 401.
- Full client lint still fails on the existing synchronous effect in
  `TracksCatalogue.tsx`. Production prerendering fails because root layout reads
  locale cookies outside Suspense; reproduced on the starting `origin/main`.
- Media checks use the existing local FFmpeg/Chromaprint binaries. No tests added.
