# Walkthrough preparation (20 minutes)

Read and run the code yourself before submitting. Be transparent about using an AI coding assistant, and make your own review, changes and deployment verification. Do not certify authorship/understanding until you can explain the implementation.

## 1. Demo (5 minutes)
- Open the app in two tabs. Point out match id demo, sequence, deliveries arriving every three seconds.
- Create a fan account. Submit a prediction for the displayed next over; refresh and show it is stored. After the over, show leaderboard points.
- Post safe chat and try a clearly abusive message; it should be blocked. Ask for top scorer and run rate. Ask a question about the future; show refusal.
- Disconnect Wi-Fi or use browser offline mode, wait for deliveries, reconnect and show sequence recovery.
- Inspect /api/health and the browser Network → WS tab. Verify AI is configured rather than fallback.

## 2. Data and APIs (5 minutes)
- Walk through the source map in ARCHITECTURE.md.
- Explain unique sequence key and why persistence occurs before live fanout.
- Explain why a wide/no-ball does not advance legal overs, but does add one run and locks that over.
- Explain password scrypt + salt, bearer session tokens, server-assigned role and admin-only simulation.

## 3. Realtime and predictions (5 minutes)
**How does reconnect work?** The client connects with lastSeq. The database returns all indexed events greater than that number, ordered. The server writes the replay synchronously before adding the peer to the live set. The client ignores duplicates and reconnects on a gap.

**What stops two predictions?** A unique composite constraint plus a transaction and state check; the first delivery locks its over. Any extra delivery also locks it.

**Why do points update instantly?** The same transaction saves the ball and settles the completed over. Then the leaderboard broadcasts.

## 4. AI and scale (5 minutes)
**How do you stop invented stats?** The backend computes numbers from stored records. The LLM selects a bounded fact ID or refuses. It cannot write a new numerical answer. Commentary uses approved factual sentences and bounded LLM choices.

**Why use asynchronous commentary?** A provider call can take seconds or fail. Persist and broadcast the ball immediately. Enrich it separately. Fallback is labeled.

**What breaks first at 100,000 fans?** Socket capacity and egress, event-loop replay work, single SQLite writer and provider quotas. Move to separate simulator and persistent event log, Redis pub/sub hubs and AI queue. Don't claim G1 is implemented.

## Suggested 3-line submission description (edit only after live verification)

Krikbuzz Live is a mobile-first simulated cricket match centre featuring live scorecards, ordered reconnect replay, over predictions, leaderboard and moderated fan chat.
It uses Node.js, persistent SQLite, native WebSockets and a configured LLM with database-derived facts for grounded commentary and match Q&A.
Next, I would add Redis-backed multi-instance fanout, a durable distributed event log and background wicket push notifications.
