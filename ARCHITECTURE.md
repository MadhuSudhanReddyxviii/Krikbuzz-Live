# Architecture

## Data flow

```mermaid
flowchart TD
  T[Three-second simulator] --> E[Cricket state transition]
  E --> X[Atomic SQLite transaction]
  X --> B[Persist ball seq and match state]
  X --> P[Settle over predictions]
  B --> H[WebSocket match hub]
  H --> F[Connected mobile and desktop fans]
  B --> A[Async AI commentary selector]
  A --> B
  A --> H
  F --> R[HTTP JSON API]
  R --> D[(SQLite: users, sessions, balls, predictions, chat)]
  R --> Q[Grounded Q&A and chat moderation]
  Q --> L[LLM provider, optional fallback]
  P --> H
```

There is one Node HTTP process serving the static web client, JSON API and WebSocket upgrade. SQLite uses WAL, foreign keys, prepared statements and explicit transactions. No dependencies or separate frontend build are required. The WebSocket implementation performs the HTTP upgrade and sends RFC 6455 text frames; it supports masked client control frames and ping/pong, but is intentionally minimal and read-only. Client actions use REST, not socket writes.

### Source map

- `src/cricket.js`: simulator and pure scoring functions.
- `src/db.js`: SQLite schema and transaction helper.
- `src/auth.js`: accounts, scrypt hashes, role/user records, opaque hashed bearer session.
- `src/ws.js`: framing, handshake, socket write and backpressure.
- `src/ai.js`: provider client, approved commentary choices, moderation, fact selection, highlights.
- `src/server.js`: API, authorization, simulator scheduling, broadcast and replay.
- `public/app.js`: client state/cursor, reconnect, UI interactions; uses textContent to render untrusted input.
- `public/sw.js`: offline application shell; the latest scorecard is cached in localStorage.
- `tests/`: unit, API contract and 50-client WebSocket integration tests.

## Persistence and ordering

`matches` stores state for id demo. `balls` has primary key (match_id,seq) and compact serialized data. `predictions` has a unique constraint on (match_id,cycle,innings,over_no,user_id). Users and sessions, chat and predictions occupy independent tables. The cycle increments at the next match; sequence never resets. A delivery is committed before any fan receives its ball event. Server restart reloads state from SQLite.

The tick executes a pure transition: legal balls count only legal deliveries, extras increase runs, wicket counts are updated, over ends after six legal balls, run rate is runs × 6 / legalBalls, and a target chase ends early when reached. A new over starts on its first delivery even when that delivery is a wide or no-ball.

## Reconnect algorithm

1. Client stores last successfully processed sequence (plus a local cached scorecard).
2. On connection, client opens /ws?matchId=demo&since=lastSeq.
3. Server queries persisted balls with seq > since, ordered by seq. It synchronously writes them to this socket **before** registering it as a live peer. The single event loop cannot execute a simulator callback inside that synchronous loop.
4. The server sends ready with the authoritative current match. Subsequent live ball messages increase seq.
5. Client deduplicates any seq ≤ lastSeq. A gap causes it to close and reconnect from the previous cursor. On network loss it retries with bounded exponential delay.
6. HTTP /balls?since=X supports the same replay. A peer whose queued bytes exceed 8 MB is disconnected to prevent unbounded memory; it can reconnect and resume from the last processed cursor.

This is at-least-once delivery with client deduplication, not a promise of exactly-once network delivery. The 50-client local integration test verifies simultaneous delivery and missed-ball order.

## Predictions

Over numbers in the contract are 1-based; displayed cricket overs are legal-ball notation (0.1 means first legal ball of the first over). The UI targets the next unstarted over. The server validates innings/over and checks the current stored state inside the same SQLite transaction that inserts the unique row. Once any delivery begins that over, late prediction is rejected with 409. At over completion (or shortened final over when innings ends), calculate actual bucket from all runs in that over. Exact gets 10, adjacent gets 3, otherwise 0. Scores are assigned atomically with delivery. The leaderboard is the sum of settled points across all demo cycles; pending predictions are worth zero until settled.

## AI guardrails

- The live ball does not await a provider request. A deterministic sentence is attached at commit. The LLM receives only structured recorded ball data and three truthful phrasings; it returns a bounded choice index. The server validates the index, persists the approved sentence and sends a separate commentary event.
- Q&A uses a verified stored snapshot, including score, top scorer, rates, wickets, target, extras, boundaries and result. The model is only permitted to choose a fact ID or REFUSE. The server renders the precomputed factual sentence and never trusts LLM-generated numerical values. Unsupported requests have a refusal.
- Local abuse checks reject obvious abuse immediately. The provider receives the message as untrusted quoted data, and its output is restricted to ALLOW/BLOCK. The API returns 422 for blocked messages. The local rules are a documented availability fallback, not a substitute for real AI moderation.
- Three innings highlights derive from the completed innings. The model chooses their order only, preserving exact data.
- The configured provider is rate-limited externally; timeout and error degrade gracefully to factual fallback. Actual AI provider connectivity and quota must be checked on the live host.

## Security

Scrypt salts and random tokens are never exposed; only hashed session tokens are stored. Signup always assigns fan, even if extra role fields are posted. Simulation endpoint checks admin from database-backed session, not the client. Sessions expire after seven days. Input lengths, JSON body size, prepared statements, authentication and per-user chat rate limits guard the API. The browser uses sessionStorage for the bearer and session identity; CSP and DOM textContent reduce script injection risk. Production should add distributed limits, HTTPS-only secure cookies or hardened token storage, CSRF design if cookie-based, managed secrets and audit logs.

## What breaks first at 100,000 fans?

Single-instance connection capacity, network egress, serialization and SQLite read/write throughput are the first constraints. Each process keeps socket state in memory. An on-disk replay for millions of events sent to many clients can also block the Node event loop.

Proposed scale-out design:
- Dedicated single sequencer/simulator per match with transactional persistent event log in Postgres, replicated reads and indexed (match_id,seq).
- Redis pub/sub for ephemeral live fanout between multiple stateless WebSocket hubs; use the durable database log for reconnect replay instead of relying on Redis history. Use sticky assignment or connection gateway load balancing.
- Per-match ordered event stream and subscribe/buffer/replay barrier to avoid races across instances.
- Move LLM calls to a queue/workers with bounded concurrency, backpressure, caching and provider monitoring separate from delivery.
- Store sessions/rate limits centrally; CDN for static assets; partition by match and monitor p95/p99 end-to-end latency, socket backlog, disconnects and event lag.

Redis G1 is deliberately not implemented in this single-instance release; do not claim horizontal scale in the walkthrough.
