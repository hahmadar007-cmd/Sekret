#include "worker_pool.h"
#include <pthread.h>
#include <stdlib.h>

// A single consumer per shard serializes broadcasts for each room.
// The epoll thread never blocks on a full queue.
#define CAPACITY 320
typedef struct {
    pthread_t thread;
    pthread_mutex_t lock;
    pthread_cond_t ready;
    ChatJob jobs[CAPACITY];
    size_t head, used;
    bool stop;
} Queue;

static Queue *queues;
static size_t count;
static ChatJobHandler handle;

static void *worker(void *arg) {
    Queue *q = arg;
    for (;;) {
        pthread_mutex_lock(&q->lock);
        while (!q->used && !q->stop)
            pthread_cond_wait(&q->ready, &q->lock);
        if (!q->used) {
            pthread_mutex_unlock(&q->lock);
            return NULL;
        }
        ChatJob job = q->jobs[q->head];
        q->head = (q->head + 1) % CAPACITY;
        --q->used;
        pthread_mutex_unlock(&q->lock);
        handle(&job);
    }
}

// The epoll thread stops submitting before shutdown.
void worker_pool_shutdown(void) {
    for (size_t i = 0; i < count; ++i) {
        Queue *q = &queues[i];
        pthread_mutex_lock(&q->lock);
        q->stop = true;
        pthread_cond_signal(&q->ready);
        pthread_mutex_unlock(&q->lock);
    }
    for (size_t i = 0; i < count; ++i) {
        pthread_join(queues[i].thread, NULL);
        pthread_cond_destroy(&queues[i].ready);
        pthread_mutex_destroy(&queues[i].lock);
    }
    free(queues);
    queues = NULL;
    count = 0;
}

int worker_pool_init(size_t n, ChatJobHandler callback) {
    if (!n || !callback || queues) return -1;
    queues = calloc(n, sizeof(*queues));
    if (!queues) return -1;
    handle = callback;
    for (; count < n; ++count) {
        Queue *q = &queues[count];
        if (pthread_mutex_init(&q->lock, NULL)) break;
        if (pthread_cond_init(&q->ready, NULL)) {
            pthread_mutex_destroy(&q->lock);
            break;
        }
        if (pthread_create(&q->thread, NULL, worker, q)) {
            pthread_cond_destroy(&q->ready);
            pthread_mutex_destroy(&q->lock);
            break;
        }
    }
    if (count == n) return 0;
    worker_pool_shutdown();
    return -1;
}

int worker_pool_submit(const ChatJob *job) {
    if (!job || !count || job->room.id < 0 || job->room.id >= MAX_ROOMS) return -1;
    Queue *q = &queues[(size_t) job->room.id % count];
    pthread_mutex_lock(&q->lock);
    if (q->used == CAPACITY || q->stop) {
        pthread_mutex_unlock(&q->lock);
        return -1;
    }
    q->jobs[(q->head + q->used) % CAPACITY] = *job;
    ++q->used;
    pthread_cond_signal(&q->ready);
    pthread_mutex_unlock(&q->lock);
    return 0;
}
