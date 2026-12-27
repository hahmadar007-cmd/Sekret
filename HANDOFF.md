# Sprint 4 checkpoint

Branch `release/sprint-4`. Base `383035635ab828eaefc26d9883f3e6997a3093cd` on feat/conversations. GitHub PRs 6, 7, 8 and 11 form the dependency chain. PR 4 is already in this history and 10 has the same tip as 8. PR 9 diverges. Keep its separate schema out of the live database pending review. Latest base CI cancelled. Release, production and hardware acceptance pending.

Resume with `git fetch origin && git switch release/sprint-4 && git pull --ff-only && git rev-parse HEAD`. See the branch history for exact revisions. Qasim is responsible for integration with Codex assistance.

## OS checkpoint

Run `make check` then `python3 tests/load.py ./sekret_server` on isolated Linux. The benchmark starts and terminates its own process. See evidence/tcp.json for the actual 200-client run. The TCP layer uses USER identification. JWT authentication happens in Express. These numbers exclude the proxy and database. Four FIFO shards each accept 320 jobs, each job holds a membership snapshot, each of 320 peers can hold 128 output frames and the process supports 512 named rooms. Frame and text ceilings stay 640 and 512 bytes. Backpressure disconnects slow peers. One loopback control connection receives a monotonic timerfd tick every two seconds and prompts SQL cleanup. SQL deadlines filter all reads independently and a minute sweep covers daemon outages. AddressSanitizer and UBSan smoke/load passed with leak detection disabled because the sandbox tracer prevents LeakSanitizer. Repeat with leaks enabled on plain Linux.

## Pause on 27 December 2026

Last synchronized backend commit c21a0833c0e59553d0cca5c469311b499d87dceb on the team branch and mQ-beep/Sekret deployment fork. Hostless Free has the fork and release/sprint-4 selected in the new app configuration form. No deployment was submitted. Neon Free project Sekret exists. No database secret was transferred, no remote migration was performed and no public endpoint has been tested. Use only free services without payment details. Keep provider credentials out of Git. No merge, tag or release.

Local Linux checks passed with a disposable PostgreSQL instance, strict C checks, 30 backend tests, real chat delivery, account recovery, encrypted envelope round trip, expiry, core outage and restart persistence. The C timer now gates SQL cleanup by the next known deadline. These checks used separate processes. The hosted Docker target and proxy still require validation.

This commit preserves unfinished browser code for transfer chunks, MediaRecorder and TweetNaCl. Do not deploy this revision. Resume by wiring identity and key change handling in Conversations.jsx, gating private rooms on a verified peer key and passing box and encryptMessage to LiveChat. Wire recovery, settings and call controls. Run frontend tests and a fresh production build, two-browser QA, Compose and single-container tests behind HTTPS including WSS, startup, idle use and restart. Fast-forward the fork only to a tested revision. Then configure Hostless Dockerfile, platform PORT and Neon DATABASE_URL via secret UI. Check quotas, external access and physical phones before release. No independent crypto review or hardware acceptance yet.
