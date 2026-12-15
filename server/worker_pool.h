#ifndef SEKRET_WORKER_POOL_H
#define SEKRET_WORKER_POOL_H

#include "common.h"

/*
 * Copy submitted jobs into bounded queues. All jobs for the same room use
 * the same FIFO queue. Submission returns -1 immediately if the queue is full.
 * Shutdown returns after joining every worker.
 */
int worker_pool_init(size_t worker_count, ChatJobHandler handle_job);
int worker_pool_submit(const ChatJob *job);
void worker_pool_shutdown(void);

#endif
