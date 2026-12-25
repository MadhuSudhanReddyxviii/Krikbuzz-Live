# Verification report

The final test suite passed **12 of 12 tests** in a local Node.js 24 environment.

| Check | Local result |
| --- | --- |
| Auth, role enforcement, API contract, score consistency, prediction lock/unique/settle | Pass |
| 50-client simultaneous WebSocket fanout and ordered missed-ball replay | Pass (17.6 ms in the final run) |
| Chat moderation, broadcast, five-attempt rate limit | Pass |
| Grounded Q&A and unsupported-question refusal | Pass |
| Non-blocking delayed commentary | Pass |
| SQLite restart persistence | Pass |
| Static application and PWA assets | Pass |
| OpenAI-compatible provider interaction | Pass using a local mock; real provider not tested |
| Illegal-delivery accounting and over progression | Pass |
| Adjacent prediction bucket points | Pass |
| Innings completion, chase, cycle and monotonic sequence | Pass |
| Locking after a wide | Pass |

Command: `npm test`. Public-host performance may differ. Run `node scripts/live-check.mjs https://YOUR-LIVE-LINK` after deployment.

The browser executable was unavailable in this environment; mobile/desktop visual layout, service worker offline behavior and voice permission behavior must still be tested in an actual browser. Hosting, real AI API key access, actual provider quota and live URL were not verified.

The separate live-check script was also exercised against the local continuously running 3-second simulator: 50 sockets received the same ball with an 11 ms arrival spread (14 ms maximum timestamp delay); reconnect replay returned 2 consecutive missed balls. This was not a test of an externally hosted URL.
