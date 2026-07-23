# Nested Comments System

A real-time, nested-comments full-stack app. Next.js (App Router, JSX) frontend,
Node.js/Express + `ws` backend, MongoDB for storage.

```
nested-comments/
├── backend/     Express REST API + WebSocket server + MongoDB models
└── frontend/    Next.js App Router UI (plain JSX, no TypeScript)
```

## Setup

### Backend

```bash
cd backend
cp .env.example .env      # edit JWT_SECRET, MONGO_URI if needed
npm install
# requires a running MongoDB (local `mongod`, Docker, or Atlas) at MONGO_URI
npm run seed               # optional: creates alice/bob (password123) + a sample thread
npm run dev                 # nodemon, http://localhost:4000
npm test                    # jest + supertest + mongodb-memory-server (no real Mongo needed for tests)
```

### Frontend

```bash
cd frontend
cp .env.local.example .env.local
npm install
npm run dev                 # http://localhost:3000
```

Env vars, all documented in the `.env*.example` files:

| Backend | Frontend |
|---|---|
| `PORT`, `MONGO_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `CORS_ORIGIN`, `EDIT_WINDOW_MINUTES`, `RATE_LIMIT_WINDOW_MS` | `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` |

## Architecture

```
 Browser (Next.js, JSX)
   │
   ├─ REST  ──────────────►  Express API  ──────────────►  MongoDB
   │  (auth, CRUD, search,                                 (users, comments,
   │   cursor pagination)                                   event counter)
   │
   └─ WebSocket (/ws) ◄────  ws server  ◄── publishes on every
      auto-reconnect,                       create/edit/delete/like,
      resume{lastEventId}                   backed by a bounded in-memory
                                             ring buffer keyed by eventId
```

- **Frontend (App Router, chosen over Pages Router):** App Router gives colocated
  layouts (`app/layout.jsx` wraps every page in `AuthProvider` / `ToastProvider`
  / the offline banner once, not per-page), and is the actively developed Next.js
  convention — Pages Router is legacy-maintenance mode. The trade-off is a
  slightly steeper mental model (server vs. client components); since almost
  every piece of this app is interactive/stateful, most files are explicit
  `'use client'` components, and `layout.jsx` is the only server component
  (it just exports `metadata` and renders the client `Providers` wrapper).
- **Backend:** a single Express app (`src/app.js`) with an HTTP server that the
  `ws` WebSocket server attaches to directly (`src/ws/wsServer.js`), so REST
  and WebSocket share one port and one auth mechanism (the same JWT is passed
  as `?token=` on the socket URL).
- **Database — MongoDB, justified:** comments are a naturally document-shaped,
  read-heavy, schema-light entity (`author` is embedded, `likedBy` is an
  array field) and the access pattern is "fetch a root page, then fetch a
  whole thread's descendants" rather than complex joins — a good fit for
  Mongo over normalizing into a relational schema. The one place a document
  model requires care is the monotonic `eventId`: Mongo has no built-in
  auto-increment, so it's implemented as an atomic
  `findByIdAndUpdate({ $inc })` against a tiny `Counter` collection
  (`backend/src/models/Comment.js`). A SQL schema was a legitimate
  alternative (comments as a self-referencing table with a `parent_id` FK
  and a DB-native `SERIAL`/`IDENTITY` for `eventId`) — it would remove the
  need for the counter hack and make the like-toggle race condition trivial
  via a unique `(comment_id, user_id)` constraint on a `likes` table instead
  of the array-field `$addToSet`/`$pull` pattern used here. Mongo was chosen
  because the assessment's data model is already handed to us as a nested
  JSON document.

## Comment tree algorithm

Implemented once, identically, in two places for two different situations:

- **`backend/src/lib/commentTree.js`** — batch O(n) build from a flat array,
  used nowhere in the live request path (the API returns flat data; the
  algorithm ships mainly to satisfy "document your data structure choice"
  and is unit-tested directly), but is the reference implementation the
  client-side version mirrors.
- **`frontend/lib/commentStore.js`** — an incremental version of the same
  idea, because the client receives comments both in *batches* (REST) and
  *one at a time* (WebSocket), and can't afford to rebuild the whole tree
  on every single event once a thread has hundreds of comments.

Both use a **HashMap (`Map<id, node>`) plus an orphan queue
(`Map<missingParentId, node[]>`)**: index every node by id first, then wire
each node onto its parent in one more pass; anything whose parent isn't in
the map yet gets queued under the parent's id instead of being dropped. The
moment that parent *does* show up (later in the same batch, or in a later
WebSocket event), its queue is flushed onto it and the resolution recurses
(so a grandchild that arrived before its own parent, which itself arrived
before *its* parent, still gets fully re-attached instead of getting stuck
one level short). Depth is never hardcoded — a node is just `{ ...fields,
children: [] }`, so nesting is only limited by the data.

Soft-deleted comments with children are kept in the tree and rendered as
`[deleted]` (tombstoned) so their replies don't lose their position; a
soft-deleted comment with *no* children is pruned from the tree entirely
right after the build pass.

## Real-time / missed-event recovery

Every mutating REST call (create/edit/delete/like) also calls
`publish({ eventId, type, payload })` (`backend/src/ws/eventBus.js`), which
pushes onto a bounded (500-event) in-memory ring buffer and broadcasts to
every open socket. On connect *and* reconnect, the client immediately sends
`{ type: 'resume', lastEventId }`; the server replays every buffered event
newer than that id. If the client was offline longer than the buffer holds,
the server replies `resync_required` instead of silently under-delivering,
and the client re-fetches the first page via REST. **Trade-off:** the buffer
is in-process memory, which is enough for a single Node instance / this
assessment's scope; a multi-instance deployment would need a shared,
persisted event log (Redis stream or a capped Mongo collection) instead.

No `setInterval` polling exists anywhere in the client — reconnection uses
the WebSocket `close`/`error` events with exponential backoff + jitter
(`frontend/lib/useWebSocket.js`).

## Pagination + live reconciliation

Root comments are paginated with an **opaque cursor** (base64 of
`createdAt_id`, never offset/limit), sorted `createdAt desc, id desc` so the
tie-break is stable even for comments created in the same millisecond. New
root comments pushed over WebSocket are unshifted to the top of the client
store directly (`commentStore._applyCreated`); "load more" only ever
*appends* older comments and de-duplicates by id
(`hydrateRootPage` skips ids already present) — so a root that streamed in
live is never re-added by a subsequent page fetch, and the scroll position
under the user's cursor never shifts since nothing already on screen moves.

## Optimistic UI

`commentStore.addOptimistic` inserts a client-generated `temp-<random>` id
immediately; on success `replaceOptimistic` swaps just that id for the
server record (in its exact position, root or reply); on failure
`rollbackOptimistic` removes only that one node from its direct parent's
child list (or `rootIds`) and nothing else — verified in the unit tests'
sibling structure, and by construction since the rollback path never
touches any other node in the `byId`/`childrenOf` maps.

## Auth, rate limiting, assumptions

- JWT (7-day expiry by default), `bcryptjs` password hashing, persisted in
  `localStorage` on the client and re-validated against `GET /api/auth/me`
  on every page load (an expired/invalid token clears the local session
  rather than showing a broken logged-in state).
- Reads are public; every write route runs `requireAuth` after an
  `attachUser` middleware that decodes a Bearer token if present but never
  rejects on its own (so anonymous `GET`s still work).
- Rate limiting (`backend/src/middleware/rateLimit.js`) is a per-user
  in-memory sliding window, 1 request / 3s on `POST /comments`, real
  server-side middleware — documented trade-off: in-memory means it's
  per-process; a horizontally scaled deployment would move this to
  Redis `INCR`+`PEXPIRE`.
- Like/unlike race-safety: the toggle is implemented as two conditional
  atomic `findOneAndUpdate` calls (`{ likedBy: { $ne: userId } }` to like,
  `{ likedBy: userId }` to unlike) — two simultaneous requests from the same
  user can't both succeed in the same direction, so `likes` can't drift out
  of sync with `likedBy`. The client additionally debounces the button
  (300ms) and disables it while a request is in flight.
- Assumption: a single global thread (no multi-thread/board concept) — the
  assessment's data model doesn't call one out, and the "20 root comments"
  pagination requirement reads as one flat root list.

## Performance (500+ comments)

- **Scoped re-renders:** `frontend/lib/commentStore.js` is a normalized
  store (`byId`, `childrenOf`) with per-id pub/sub. `CommentNode` subscribes
  via `useSyncExternalStore` to exactly its own id and its own children
  list — a like on comment #47 calls `notifyNode('47')`, which only wakes
  the one `useSyncExternalStore` listener registered for `'47'`. No parent,
  sibling, or ancestor component re-renders.
- **Lazy mounting:** `CommentTree`'s `LazyMount` wrapper uses
  `IntersectionObserver` (600px pre-mount margin) to keep root threads that
  are far below the fold as an empty placeholder `div` with a reserved
  height, only mounting the real subtree (and firing its `GET
  /:rootId/replies` fetch) once it's about to scroll into view. This was
  chosen over pulling in a virtualization library to keep the "no
  tree/list library" constraint unambiguous and keep the mechanism easy to
  audit; the trade-off is it's viewport-based lazy mounting rather than true
  fixed-window virtualization, so a very long single thread (hundreds of
  replies under one root) doesn't get windowed the same way root comments
  do — deep threads instead rely on **auto-collapse past depth 3**
  (`AUTO_COLLAPSE_DEPTH` in `CommentNode.jsx`), which bounds how much of a
  deep thread renders by default regardless of its total size.

## Testing strategy

- **`backend/tests/tree.test.js`** — unit tests for the tree algorithm in
  isolation: simple parent→child, unlimited depth, orphan re-attachment
  (child arrives before parent), multi-level orphan chains, orphans with no
  parent anywhere in the batch (flagged, not dropped), tombstoning a
  soft-deleted comment *with* children (stays, message blanked), pruning a
  soft-deleted *leaf*, and confirming a tombstoned node's descendants keep
  their position.
- **`backend/tests/comments.api.test.js`** — API tests against an in-memory
  Mongo (`mongodb-memory-server`, via `supertest`): unauthenticated write
  rejected (401), authenticated write succeeds (201) with the right author
  attached, deleting someone else's comment is forbidden (403), the 3-second
  POST rate limit returns 429 with `Retry-After` on a second immediate post,
  cursor pagination returns pages newest-first with zero id overlap across
  pages, and like/unlike toggling stays consistent between `likes` and
  `likedBy`.
- Not covered by automated tests (documented rather than silently skipped):
  WebSocket reconnection/replay and the frontend optimistic-UI rollback
  path are structurally covered by the code (see sections above) but would
  need a browser-level (Playwright) test to exercise end-to-end; out of
  scope for the 24-hour window.

## AI usage

This project (backend, frontend, tests, and this README) was generated with
AI assistance (Claude) from the assessment brief, in a single pass, then
reviewed for correctness against each numbered requirement. Areas most worth
a second human review: the orphan/tombstone edge cases in
`commentStore.js`, the WebSocket resync-buffer sizing trade-off, and the
lazy-mount vs. true-virtualization trade-off for very deep single threads
noted above.
#   N e s t e d - C o m m n e t  
 