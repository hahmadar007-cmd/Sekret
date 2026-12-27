# Sprint 4 checkpoint

Branch `release/sprint-4`. Base `383035635ab828eaefc26d9883f3e6997a3093cd` on feat/conversations. GitHub PRs 6, 7, 8 and 11 form the dependency chain. PR 4 is already in this history and 10 has the same tip as 8. PR 9 diverges. Keep its separate schema out of the live database pending review. Latest base CI cancelled. Release, production and hardware acceptance pending.

Resume with `git fetch origin && git switch release/sprint-4 && git pull --ff-only && git rev-parse HEAD`. See the branch history for exact revisions. Qasim is responsible for integration with Codex assistance.

## OS checkpoint

Run `make check` then `python3 tests/load.py ./sekret_server` on isolated Linux. The benchmark starts and terminates its own process. See evidence/tcp.json for the actual 200-client run. The TCP layer uses USER identification. JWT authentication happens in Express. These numbers exclude the proxy and database. Four FIFO shards each accept 320 jobs, each job holds a membership snapshot, each of 320 peers can hold 128 output frames and the process supports 512 named rooms. Frame and text ceilings stay 640 and 512 bytes. Backpressure disconnects slow peers. One loopback control connection receives a monotonic timerfd tick every two seconds and prompts SQL cleanup. SQL deadlines filter all reads independently and a minute sweep covers daemon outages. AddressSanitizer and UBSan smoke/load passed with leak detection disabled because the sandbox tracer prevents LeakSanitizer. Repeat with leaks enabled on plain Linux.
