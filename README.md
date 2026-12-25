# Krikbuzz Live

A real-time, mobile-first cricket match centre for India AI Open Round 2 (Full Stack Developer — Build). The match is simulated, not an official cricket feed.

## Run locally

Requirements: **Node.js 24+** (including built-in SQLite), no npm packages needed.

```bash
npm start
# Open http://localhost:3000
npm test
```

The app starts the persistent demo simulator automatically. A fresh delivery is written and broadcast every three seconds, with two five-over innings per match. New cycles retain globally increasing sequence numbers. Data is saved in `data/krikbuzz.sqlite`; do not commit this directory.

On Windows, copy the supplied configuration if you need AI or an admin account:

```powershell
Copy-Item .env.example .env
notepad .env
npm start
```

Use a provider API key in the local `.env` (gitignored) or the hosting dashboard's secret environment variables. Never paste a real key into a repository or frontend code. Make sure the selected model is available on your provider account.

| Variable | Purpose |
| --- | --- |
| PORT | HTTP/WS port (default 3000) |
| DB_PATH | Persistent SQLite file |
| BALL_INTERVAL_MS | Delivery interval, maximum 3000 |
| AI_API_KEY | Optional OpenAI-compatible provider key; **required for actual LLM features** |
| AI_BASE_URL | Provider endpoint, default Groq's OpenAI-compatible URL |
| AI_MODEL | Provider model, configurable; default openai/gpt-oss-20b |
| ADMIN_EMAIL, ADMIN_PASSWORD | Optional initial admin credentials (at least 8 password characters) |

The provider implementation works with OpenAI-compatible chat-completions endpoints. It asks the model to select an approved commentary line for each ball, a fact ID for grounded Q&A, a chat moderation decision, and a highlight order. A deterministic fallback is deliberately labeled when the key is absent, the model is unavailable, or a response fails validation. Set a valid key and check commentary source `ai` before submitting. There may be provider rate limits and charges for nonstop commentary; calculate quota for roughly 28,800 deliveries per day and monitor usage.

## What is included

- Secure signup/login with unique email, salted scrypt password hashes, hashed opaque seven-day bearer sessions; roles assigned on the server. Admin-only simulation endpoint.
- Simulator persists each ball and match state together. Legal delivery, runs, wickets, extras, over count, current run rate, batter stats, chase and match cycle.
- Match-scoped WebSocket fanout and ordered sequence replay on reconnect. The initial replay runs synchronously before the client joins the live group.
- Over-run predictions with one prediction per user/over/cycle, first-delivery locking (including extras), 10 points exact, 3 adjacent, 0 otherwise; live leaderboard.
- Fan chat with validated messages, 5 attempts per 10 seconds, blocking and LLM moderation when configured.
- AI commentary enrichment is asynchronous; the ball is always sent immediately. Q&A returns verified factual text from the stored scorecard. Three stored-data innings highlights.
- Responsive mobile/desktop UI, loading and empty/error states, accessible form labels/keyboard focus, reconnect status.
- PWA manifest/service worker, cached shell and last scorecard for offline use; voice input for Ask on browsers that support SpeechRecognition.

## HTTP contract

All endpoints use JSON. Authenticated calls send `Authorization: Bearer <token>`.

| Method and route | Input / response |
| --- | --- |
| GET /api/health | `{"status":"ok"}` |
| POST /api/auth/signup | email, password, name → token, user |
| POST /api/auth/login | email, password → token, user |
| GET /api/matches | matches array (contains demo) |
| GET /api/matches/demo | match and recent balls |
| GET /api/matches/demo/balls?since=12 | balls with seq > 12, ascending |
| POST /api/matches/demo/predictions | innings (1–2), over (1–5, **1-based**), bucket ("0-5", "6-10", "11+"); optional cycle to reject stale UI |
| GET /api/matches/demo/predictions | Your predictions (auth) |
| GET /api/matches/demo/leaderboard | leaderboard |
| GET /api/matches/demo/chat | recent messages |
| POST /api/matches/demo/chat | text; 422 blocked, 429 rate limited |
| POST /api/matches/demo/ask | question → answer, source |
| POST /api/matches/demo/simulate | Admin only → ball |

WebSocket: `/ws?matchId=demo&since=0`. Ball payload includes `type:"ball"`, increasing integer `seq`, innings, over, score, legalBall, outcome, commentary, timestamp. The replay uses persisted ball records; live message additionally contains current match snapshot. Additional messages: ready, commentary, leaderboard, chat, summary.

## Deployment checklist

A static/serverless-only host is unsuitable: this project needs a **continuously running Node process, WebSockets and persistent disk**. The repository includes a Dockerfile, compose.yaml and Render Blueprint. The Blueprint requests a paid always-on starter service with a 5 GB disk; review its price before creating anything. Free Render instances sleep and lose ephemeral data, so do not use them for the deadline requirement.

1. Create an empty **public GitHub repository**, created after the competition start date. Initialize and push the files (do not include .env or data).
2. On Render choose a new Blueprint connected to your repository and review the plan, disk and costs. Supply provider API key and your own admin credentials through secure environment fields. If the mounted disk is not writable by the container's node user, adjust its ownership/permissions from the hosting console. For another Docker host, map a persistent writable volume to /data and expose PORT.
3. Deploy and open the generated HTTPS URL. Verify /api/health, create a fan account, test two browser tabs, test offline/reconnect, make a prediction, moderate a test chat and ask about the score. The UI indicates when the AI is merely in fallback mode. Confirm that stored balls survive restart.
4. Run the read-only public WebSocket test:
   ```bash
   node scripts/live-check.mjs https://YOUR-LIVE-LINK
   ```
5. Keep the service funded/active until 31 January. Submit the public repo and working live link only after verifying the live deployment and personally reviewing the code.

Docker locally: `docker compose up --build` (then visit http://localhost:3000).

References: [Render Blueprint](https://render.com/docs/blueprint-spec), [persistent disks](https://render.com/docs/disks), [free service limits](https://render.com/docs/free), [Groq compatibility](https://console.groq.com/docs/openai), [model list](https://console.groq.com/docs/models).

## Tests

`npm test` runs the reproducible Node test suite for score consistency, extras, cycling, prediction scoring, auth/roles, replay, 50-client fanout, chat moderation/rate limits, grounded Q&A, non-blocking commentary, and persistence. The 50-client test is local, not a guarantee of public latency; run the live-check script after deployment.

## Trade-offs and known limitations

- This is a single-process demo, not a horizontally scaled 100,000-fan deployment. Redis pub/sub/multi-instance (G1) is not included. Read ARCHITECTURE.md for a scaling plan.
- The simulator is a simplified short-format match (no full cricket rulebook, DRS, strike-rate exception rules, or external feeds).
- The LLM uses a constrained selection approach to avoid hallucinated numbers. Without configured provider access, it falls back to factual templates/rules; this does not fulfill the actual LLM requirement until a provider is verified. A large continuous provider workload can be billable.
- PWA offline use displays the last cached scorecard; it does not invent new balls. Voice depends on device/browser permissions and support. Background web push is not included.
- API and load tests ran locally. Visual/browser testing and public deployment were not verified in the build environment because the browser executable was unavailable. Complete live browser testing before submission.
