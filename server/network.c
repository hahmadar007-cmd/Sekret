#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "network.h"

#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/signalfd.h>
#include <sys/timerfd.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>

#define FRAME_HEADER_BYTES 4
#define MAX_WIRE_FRAME (FRAME_HEADER_BYTES + MAX_FRAME_PAYLOAD)
#define OUT_QUEUE_CAPACITY MAX_CLIENTS
#define EPOLL_BATCH_SIZE 128

typedef struct {
    uint8_t data[MAX_WIRE_FRAME];
    size_t length;
    size_t sent;
} OutFrame;

typedef struct {
    bool active;
    bool closing;
    bool watching_write;
    int fd;
    ClientId id;
    uint8_t recv_buf[MAX_WIRE_FRAME];
    size_t recv_used;
    OutFrame out_queue[OUT_QUEUE_CAPACITY];
    size_t out_head;
    size_t out_count;
} Peer;

typedef struct {
    bool initialized;
    int listener_fd;
    int epoll_fd;
    int timer_fd;
    int signal_fd;
    int wake_fd;
    NetworkCallbacks callbacks;
    pthread_mutex_t lock;
    Peer peers[MAX_CLIENTS];
} NetworkState;

static NetworkState g_net = {
    .initialized = false,
    .listener_fd = -1,
    .epoll_fd = -1,
    .timer_fd = -1,
    .signal_fd = -1,
    .wake_fd = -1,
};

static void close_fd(int fd) {
    if (fd >= 0 && close(fd) == -1) {
        perror("close");
    }
}

static void reset_peer(Peer *peer) {
    peer->active = false;
    peer->closing = false;
    peer->watching_write = false;
    peer->fd = -1;
    peer->id = 0;
    peer->recv_used = 0;
    peer->out_head = 0;
    peer->out_count = 0;
}

static int epoll_add_fd(int fd, uint32_t events) {
    struct epoll_event event = {
        .events = events,
        .data.fd = fd,
    };

    if (epoll_ctl(g_net.epoll_fd, EPOLL_CTL_ADD, fd, &event) == -1) {
        perror("epoll_ctl(ADD)");
        return -1;
    }
    return 0;
}

static int update_peer_events(Peer *peer, bool watch_write) {
    struct epoll_event event;
    uint32_t events = EPOLLIN;

    if (peer->watching_write == watch_write) {
        return 0;
    }

    if (watch_write) {
        events |= EPOLLOUT;
    }

    event.events = events;
    event.data.fd = peer->fd;

    if (epoll_ctl(g_net.epoll_fd, EPOLL_CTL_MOD, peer->fd, &event) == -1) {
        perror("epoll_ctl(MOD)");
        return -1;
    }

    peer->watching_write = watch_write;
    return 0;
}

static Peer *find_peer_by_fd(int fd) {
    if (fd < 0) {
        return NULL;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_net.peers[i].active && g_net.peers[i].fd == fd) {
            return &g_net.peers[i];
        }
    }

    return NULL;
}

static Peer *find_peer_by_id_locked(ClientId id) {
    if (id == 0) {
        return NULL;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_net.peers[i].active && g_net.peers[i].id == id) {
            return &g_net.peers[i];
        }
    }

    return NULL;
}

static void wake_event_loop(void) {
    uint64_t one = 1;
    ssize_t written;
    do {
        written = write(g_net.wake_fd, &one, sizeof(one));
    } while (written == -1 && errno == EINTR);

    if (written == -1 && errno != EAGAIN && errno != EINTR) {
        perror("eventfd write");
    }
}

static void drain_wake_fd(void) {
    uint64_t value;

    for (;;) {
        ssize_t n = read(g_net.wake_fd, &value, sizeof(value));
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            if (errno != EAGAIN && errno != EWOULDBLOCK) {
                perror("eventfd read");
            }
            break;
        }
        if (n == 0) {
            break;
        }
    }
}

static void disconnect_peer(Peer *peer) {
    ClientId id;
    int fd;

    pthread_mutex_lock(&g_net.lock);
    if (!peer->active) {
        pthread_mutex_unlock(&g_net.lock);
        return;
    }
    id = peer->id;
    fd = peer->fd;
    reset_peer(peer);
    pthread_mutex_unlock(&g_net.lock);

    if (g_net.epoll_fd >= 0 && fd >= 0) {
        if (epoll_ctl(g_net.epoll_fd, EPOLL_CTL_DEL, fd, NULL) == -1 &&
            errno != EBADF && errno != ENOENT) {
            perror("epoll_ctl(DEL)");
        }
    }

    close_fd(fd);
    g_net.callbacks.on_disconnect(id);
}

static bool flush_peer_writes(Peer *peer) {
    for (;;) {
        OutFrame *frame;
        const uint8_t *ptr;
        size_t remaining;
        int fd;

        pthread_mutex_lock(&g_net.lock);
        if (!peer->active || peer->closing) {
            pthread_mutex_unlock(&g_net.lock);
            return false;
        }

        if (peer->out_count == 0) {
            bool stop_watching = peer->watching_write;
            pthread_mutex_unlock(&g_net.lock);
            if (stop_watching && update_peer_events(peer, false) == -1) {
                return false;
            }
            return true;
        }

        frame = &peer->out_queue[peer->out_head];
        ptr = frame->data + frame->sent;
        remaining = frame->length - frame->sent;
        fd = peer->fd;
        pthread_mutex_unlock(&g_net.lock);

        ssize_t sent = send(fd, ptr, remaining, MSG_NOSIGNAL);
        if (sent > 0) {
            pthread_mutex_lock(&g_net.lock);
            frame->sent += (size_t)sent;
            if (frame->sent == frame->length) {
                peer->out_head = (peer->out_head + 1) % OUT_QUEUE_CAPACITY;
                peer->out_count--;
            }
            pthread_mutex_unlock(&g_net.lock);
            continue;
        }

        if (sent == 0) {
            return false;
        }

        if (sent == -1) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                if (update_peer_events(peer, true) == -1) {
                    return false;
                }
                return true;
            }
            if (errno != EPIPE && errno != ECONNRESET) {
                perror("send");
            }
            return false;
        }
    }
}

static void flush_all_peers(void) {
    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        Peer *peer = &g_net.peers[i];
        bool active;
        bool closing;
        bool has_output;

        pthread_mutex_lock(&g_net.lock);
        active = peer->active;
        closing = peer->closing;
        has_output = peer->out_count > 0;
        pthread_mutex_unlock(&g_net.lock);

        if (!active) {
            continue;
        }
        if (closing || (has_output && !flush_peer_writes(peer))) {
            disconnect_peer(peer);
        }
    }
}

static bool handle_peer_read(Peer *peer) {
    /* Level-triggered epoll will return a busy peer in the next batch. */
    for (unsigned budget = 0; budget < 8; ++budget) {
        ssize_t received = recv(peer->fd,
                                peer->recv_buf + peer->recv_used,
                                sizeof(peer->recv_buf) - peer->recv_used,
                                0);
        if (received < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                return true;
            }
            if (errno != ECONNRESET) {
                perror("recv");
            }
            return false;
        }

        if (received == 0) {
            return false;
        }

        peer->recv_used += (size_t)received;

        while (peer->recv_used >= FRAME_HEADER_BYTES) {
            uint32_t net_len;
            uint32_t frame_len;
            size_t total_len;

            memcpy(&net_len, peer->recv_buf, FRAME_HEADER_BYTES);
            frame_len = ntohl(net_len);

            if (frame_len == 0 || frame_len > MAX_FRAME_PAYLOAD) {
                return false;
            }

            total_len = FRAME_HEADER_BYTES + (size_t)frame_len;
            if (peer->recv_used < total_len) {
                break;
            }

            g_net.callbacks.on_frame(peer->id,
                                     (const char *)(peer->recv_buf + FRAME_HEADER_BYTES),
                                     (size_t)frame_len);

            pthread_mutex_lock(&g_net.lock);
            bool still_open = peer->active && !peer->closing;
            pthread_mutex_unlock(&g_net.lock);
            if (!still_open) {
                return false;
            }

            size_t remaining = peer->recv_used - total_len;
            if (remaining > 0) {
                memmove(peer->recv_buf, peer->recv_buf + total_len, remaining);
            }
            peer->recv_used = remaining;
        }
    }
    return true;
}

static int accept_pending_clients(void) {
    for (unsigned budget = 0; budget < 64; ++budget) {
        int client_fd = accept4(g_net.listener_fd, NULL, NULL,
                                SOCK_NONBLOCK | SOCK_CLOEXEC);
        if (client_fd == -1) {
            if (errno == EINTR || errno == ECONNABORTED) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                return 0;
            }
            perror("accept4");
            return -1;
        }

        Peer *slot = NULL;
        pthread_mutex_lock(&g_net.lock);
        for (size_t i = 0; i < MAX_CLIENTS; ++i) {
            if (!g_net.peers[i].active) {
                slot = &g_net.peers[i];
                break;
            }
        }
        pthread_mutex_unlock(&g_net.lock);

        if (slot == NULL) {
            close_fd(client_fd);
            continue;
        }

        ClientId id = g_net.callbacks.on_connect(client_fd);
        if (id == 0) {
            close_fd(client_fd);
            continue;
        }

        if (epoll_add_fd(client_fd, EPOLLIN) == -1) {
            g_net.callbacks.on_disconnect(id);
            close_fd(client_fd);
            continue;
        }

        pthread_mutex_lock(&g_net.lock);
        reset_peer(slot);
        slot->active = true;
        slot->fd = client_fd;
        slot->id = id;
        pthread_mutex_unlock(&g_net.lock);
    }
    return 0;
}

static int open_listener_socket(uint16_t port) {
    int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd == -1) {
        perror("socket");
        return -1;
    }

    const int reuse = 1;
    const struct sockaddr_in address = {
        .sin_family = AF_INET,
        .sin_port = htons(port),
        .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
    };

    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse)) == -1 ||
        bind(fd, (const struct sockaddr *)&address, sizeof(address)) == -1 ||
        listen(fd, MAX_CLIENTS) == -1) {
        perror("network listener");
        close_fd(fd);
        return -1;
    }

    return fd;
}

int network_init(uint16_t port, const NetworkCallbacks *callbacks) {
    sigset_t signals;
    struct rlimit limits;
    if (getrlimit(RLIMIT_NOFILE, &limits) || limits.rlim_cur < MAX_CLIENTS + 16) {
        fputs("Increase the open file limit for client and control descriptors\n", stderr);
        return -1;
    }

    if (g_net.initialized || port == 0 || callbacks == NULL ||
        callbacks->on_connect == NULL || callbacks->on_frame == NULL ||
        callbacks->on_disconnect == NULL) {
        return -1;
    }

    if (pthread_mutex_init(&g_net.lock, NULL) != 0) {
        fprintf(stderr, "Could not initialize network mutex\n");
        return -1;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        reset_peer(&g_net.peers[i]);
    }

    g_net.callbacks = *callbacks;
    g_net.listener_fd = open_listener_socket(port);
    if (g_net.listener_fd == -1) {
        goto fail_mutex;
    }

    if (sigemptyset(&signals) == -1 ||
        sigaddset(&signals, SIGINT) == -1 ||
        sigaddset(&signals, SIGTERM) == -1) {
        perror("sigemptyset/sigaddset");
        goto fail_listener;
    }

    g_net.signal_fd = signalfd(-1, &signals, SFD_CLOEXEC | SFD_NONBLOCK);
    if (g_net.signal_fd == -1) {
        perror("signalfd");
        goto fail_listener;
    }

    g_net.wake_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    if (g_net.wake_fd == -1) {
        perror("eventfd");
        goto fail_signal;
    }

    g_net.epoll_fd = epoll_create1(EPOLL_CLOEXEC);
    if (g_net.epoll_fd == -1) {
        perror("epoll_create1");
        goto fail_wake;
    }

    const struct itimerspec tick = {.it_interval = {.tv_sec=2}, .it_value = {.tv_sec=2}};
    g_net.timer_fd = timerfd_create(CLOCK_MONOTONIC, TFD_NONBLOCK | TFD_CLOEXEC);
    if (g_net.timer_fd < 0 || timerfd_settime(g_net.timer_fd, 0, &tick, NULL) ||
        epoll_add_fd(g_net.timer_fd, EPOLLIN) == -1 ||
        epoll_add_fd(g_net.signal_fd, EPOLLIN) == -1 ||
        epoll_add_fd(g_net.wake_fd, EPOLLIN) == -1 ||
        epoll_add_fd(g_net.listener_fd, EPOLLIN) == -1) {
        goto fail_epoll;
    }

    g_net.initialized = true;
    return 0;

fail_epoll:
    close_fd(g_net.timer_fd);
    g_net.timer_fd = -1;
    close_fd(g_net.epoll_fd);
    g_net.epoll_fd = -1;
fail_wake:
    close_fd(g_net.wake_fd);
    g_net.wake_fd = -1;
fail_signal:
    close_fd(g_net.signal_fd);
    g_net.signal_fd = -1;
fail_listener:
    close_fd(g_net.listener_fd);
    g_net.listener_fd = -1;
fail_mutex:
    pthread_mutex_destroy(&g_net.lock);
    return -1;
}

int network_run(void) {
    struct epoll_event events[EPOLL_BATCH_SIZE];

    if (!g_net.initialized) {
        return -1;
    }

    for (;;) {
        int count = epoll_wait(g_net.epoll_fd, events, EPOLL_BATCH_SIZE, -1);
        if (count == -1) {
            if (errno == EINTR) {
                continue;
            }
            perror("epoll_wait");
            return -1;
        }

        for (int i = 0; i < count; ++i) {
            int fd = events[i].data.fd;
            uint32_t ev = events[i].events;

            if (fd == g_net.timer_fd) {
                uint64_t ticks;
                if (read(fd, &ticks, sizeof(ticks)) == sizeof(ticks) && g_net.callbacks.on_expiry_tick)
                    g_net.callbacks.on_expiry_tick();
                continue;
            }

            if (fd == g_net.signal_fd) {
                struct signalfd_siginfo info;
                ssize_t n = read(g_net.signal_fd, &info, sizeof(info));
                if (n == (ssize_t)sizeof(info)) {
                    return 0;
                }
                if (n == -1 && (errno == EINTR || errno == EAGAIN)) {
                    continue;
                }
                fputs("Could not read shutdown signal\n", stderr);
                return -1;
            }

            if (fd == g_net.wake_fd) {
                drain_wake_fd();
                flush_all_peers();
                continue;
            }

            if (fd == g_net.listener_fd) {
                if ((ev & (EPOLLERR | EPOLLHUP)) != 0) {
                    fputs("Listener socket error\n", stderr);
                    return -1;
                }
                if (accept_pending_clients() == -1) {
                    return -1;
                }
                continue;
            }

            Peer *peer = find_peer_by_fd(fd);
            if (peer == NULL) {
                continue;
            }

            if ((ev & EPOLLIN) != 0) {
                if (!handle_peer_read(peer)) {
                    disconnect_peer(peer);
                    continue;
                }
                if (!flush_peer_writes(peer)) {
                    disconnect_peer(peer);
                    continue;
                }
            }

            if ((ev & EPOLLOUT) != 0) {
                if (!flush_peer_writes(peer)) {
                    disconnect_peer(peer);
                    continue;
                }
            }

            if ((ev & (EPOLLERR | EPOLLHUP)) != 0) {
                disconnect_peer(peer);
            }
        }
    }
}

int network_queue_frame(ClientId id, const char *payload, size_t length) {
    Peer *peer;
    OutFrame *slot;
    uint32_t net_len;
    size_t tail;

    if (!g_net.initialized || id == 0 || payload == NULL ||
        length == 0 || length > MAX_FRAME_PAYLOAD) {
        return -1;
    }

    pthread_mutex_lock(&g_net.lock);
    peer = find_peer_by_id_locked(id);
    if (peer == NULL || peer->closing) {
        pthread_mutex_unlock(&g_net.lock);
        return -1;
    }

    if (peer->out_count >= OUT_QUEUE_CAPACITY) {
        peer->closing = true;
        pthread_mutex_unlock(&g_net.lock);
        wake_event_loop();
        return -1;
    }

    tail = (peer->out_head + peer->out_count) % OUT_QUEUE_CAPACITY;
    slot = &peer->out_queue[tail];

    net_len = htonl((uint32_t)length);
    memcpy(slot->data, &net_len, FRAME_HEADER_BYTES);
    memcpy(slot->data + FRAME_HEADER_BYTES, payload, length);
    slot->length = FRAME_HEADER_BYTES + length;
    slot->sent = 0;
    bool first = peer->out_count == 0;
    peer->out_count++;

    pthread_mutex_unlock(&g_net.lock);
    if (first) wake_event_loop();
    return 0;
}

void network_shutdown(void) {
    if (!g_net.initialized) {
        return;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_net.peers[i].active) {
            disconnect_peer(&g_net.peers[i]);
        }
    }

    close_fd(g_net.timer_fd);
    g_net.timer_fd = -1;
    close_fd(g_net.epoll_fd);
    g_net.epoll_fd = -1;
    close_fd(g_net.wake_fd);
    g_net.wake_fd = -1;
    close_fd(g_net.signal_fd);
    g_net.signal_fd = -1;
    close_fd(g_net.listener_fd);
    g_net.listener_fd = -1;

    pthread_mutex_destroy(&g_net.lock);
    g_net.initialized = false;
}
