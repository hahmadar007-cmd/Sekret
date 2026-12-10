#ifndef SEKRET_NETWORK_H
#define SEKRET_NETWORK_H

#include "common.h"

/*
 * Blocks in epoll on the caller's thread. The networking module owns client
 * sockets and calls each callback on that thread. The caller blocks SIGINT
 * and SIGTERM before init so the loop can consume them with signalfd.
 * Networking must suppress SIGPIPE when writing to disconnected peers.
 */
int network_init(uint16_t port, const NetworkCallbacks *callbacks);
int network_run(void);

/*
 * Copies one payload into the client's bounded output queue and wakes the
 * event loop. Returns -1 if the peer is gone or cannot accept another frame.
 * On queue overflow the networking module schedules that peer's disconnect.
 */
int network_queue_frame(ClientId id, const char *payload, size_t length);
void network_shutdown(void);

#endif
