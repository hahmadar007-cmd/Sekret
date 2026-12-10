#include "server.h"

#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>

#ifdef SEKRET_CHAT_MODULES

#include "client.h"
#include "network.h"
#include "room.h"
#include "worker_pool.h"

#include <inttypes.h>

#define WORKER_COUNT 2

static void send_reply(ClientId id, const char *reply)
{
    /* Networking handles closed peers and full output queues. */
    (void)network_queue_frame(id, reply, strlen(reply));
}

static bool valid_name(const char *name, size_t limit)
{
    size_t length = strlen(name);
    if (length == 0 || length > limit) {
        return false;
    }

    for (size_t index = 0; index < length; ++index) {
        char letter = name[index];
        bool valid = (letter >= 'a' && letter <= 'z') ||
                     (letter >= 'A' && letter <= 'Z') ||
                     (letter >= '0' && letter <= '9') ||
                     letter == '_' || letter == '-';
        if (!valid) {
            return false;
        }
    }
    return true;
}

static void set_username(const Client *client, const char *username)
{
    if (client->username[0] != '\0') {
        send_reply(client->id, "ERR USERNAME_SET");
    } else if (!valid_name(username, MAX_USERNAME)) {
        send_reply(client->id, "ERR BAD_USERNAME");
    } else if (client_set_username(client->id, username) != 0) {
        send_reply(client->id, "ERR USERNAME_UNAVAILABLE");
    } else {
        send_reply(client->id, "OK USER");
    }
}

static void join_room(const Client *client, const char *name)
{
    if (client->room_id != NO_ROOM) {
        send_reply(client->id, "ERR ALREADY_IN_ROOM");
        return;
    }
    if (!valid_name(name, MAX_ROOM_NAME)) {
        send_reply(client->id, "ERR BAD_ROOM");
        return;
    }

    int room_id;
    if (room_join(name, client->id, &room_id) != 0) {
        send_reply(client->id, "ERR ROOM_UNAVAILABLE");
        return;
    }

    if (client_set_room(client->id, room_id) != 0) {
        if (room_leave(room_id, client->id) != 0) {
            fputs("Could not undo room join\n", stderr);
        }
        send_reply(client->id, "ERR INTERNAL");
        return;
    }

    char reply[sizeof("OK JOIN ") + MAX_ROOM_NAME];
    int length = snprintf(reply, sizeof(reply), "OK JOIN %s", name);
    if (length < 0 || (size_t)length >= sizeof(reply)) {
        send_reply(client->id, "ERR INTERNAL");
        return;
    }
    send_reply(client->id, reply);
}

static void leave_room(const Client *client)
{
    if (client->room_id == NO_ROOM) {
        send_reply(client->id, "ERR NOT_IN_ROOM");
        return;
    }
    if (room_leave(client->room_id, client->id) != 0 ||
        client_set_room(client->id, NO_ROOM) != 0) {
        send_reply(client->id, "ERR INTERNAL");
        return;
    }
    send_reply(client->id, "OK LEAVE");
}

static void submit_message(const Client *client, const char *message)
{
    if (client->room_id == NO_ROOM) {
        send_reply(client->id, "ERR NOT_IN_ROOM");
        return;
    }

    size_t length = strlen(message);
    if (length == 0 || length > MAX_MESSAGE) {
        send_reply(client->id, "ERR BAD_MESSAGE");
        return;
    }

    /* A copied membership list keeps workers out of the client registry. */
    ChatJob job = {0};
    if (room_snapshot(client->room_id, &job.room) != 0) {
        send_reply(client->id, "ERR INTERNAL");
        return;
    }
    memcpy(job.sender, client->username, sizeof(job.sender));
    memcpy(job.message, message, length + 1);

    if (worker_pool_submit(&job) != 0) {
        send_reply(client->id, "ERR BUSY");
    }
}

static void handle_frame(ClientId id, const char *payload, size_t length)
{
    Client client;
    if (client_get(id, &client) != 0) {
        return;
    }

    if (length == 0 || length > MAX_FRAME_PAYLOAD ||
        memchr(payload, '\0', length) != NULL ||
        memchr(payload, '\r', length) != NULL ||
        memchr(payload, '\n', length) != NULL) {
        send_reply(id, "ERR BAD_FRAME");
        return;
    }

    char command[MAX_FRAME_PAYLOAD + 1];
    memcpy(command, payload, length);
    command[length] = '\0';

    if (strncmp(command, "USER ", 5) == 0) {
        set_username(&client, command + 5);
    } else if (client.username[0] == '\0') {
        send_reply(id, "ERR SET_USERNAME");
    } else if (strncmp(command, "JOIN ", 5) == 0) {
        join_room(&client, command + 5);
    } else if (strcmp(command, "LEAVE") == 0) {
        leave_room(&client);
    } else if (strncmp(command, "MSG ", 4) == 0) {
        submit_message(&client, command + 4);
    } else {
        send_reply(id, "ERR BAD_COMMAND");
    }
}

static void handle_disconnect(ClientId id)
{
    Client client;
    if (client_get(id, &client) == 0 && client.room_id != NO_ROOM) {
        if (room_leave(client.room_id, id) != 0) {
            fputs("Could not remove disconnected client from its room\n", stderr);
        }
    }
    client_remove(id);
}

static void deliver_message(const ChatJob *job)
{
    uint64_t sequence;
    if (room_next_sequence(job->room.id, &sequence) != 0) {
        fputs("Could not assign a message sequence number\n", stderr);
        return;
    }

    char reply[MAX_FRAME_PAYLOAD + 1];
    int length = snprintf(reply, sizeof(reply), "MSG %s %" PRIu64 " %s %s",
                          job->room.name, sequence, job->sender, job->message);
    if (length < 0 || (size_t)length >= sizeof(reply)) {
        fputs("Could not format a room message\n", stderr);
        return;
    }

    for (size_t index = 0; index < job->room.member_count; ++index) {
        /* Networking drops delivery to peers that have disconnected. */
        (void)network_queue_frame(job->room.member_ids[index], reply, (size_t)length);
    }
}

static int run_server(uint16_t port, const sigset_t *signals)
{
    (void)signals;
    const NetworkCallbacks callbacks = {
        .on_connect = client_add,
        .on_frame = handle_frame,
        .on_disconnect = handle_disconnect,
    };
    client_init();

    if (room_init() != 0) {
        fputs("Could not initialize rooms\n", stderr);
        return -1;
    }

    int result = -1;
    if (network_init(port, &callbacks) != 0) {
        fputs("Could not initialize networking\n", stderr);
        goto close_rooms;
    }
    if (worker_pool_init(WORKER_COUNT, deliver_message) != 0) {
        fputs("Could not start workers\n", stderr);
        goto close_network;
    }

    printf("Sekret listening on 127.0.0.1:%u\n", (unsigned int)port);
    result = network_run();
    if (result != 0) {
        fputs("Networking stopped with an error\n", stderr);
    }
    worker_pool_shutdown();

close_network:
    network_shutdown();
close_rooms:
    room_shutdown();
    return result;
}

#else

#include <errno.h>
#include <netinet/in.h>
#include <sys/epoll.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <unistd.h>

static void close_descriptor(int fd)
{
    if (close(fd) == -1) {
        perror("close");
    }
}

static int open_listener(uint16_t port)
{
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
        perror("setup listener");
        close_descriptor(fd);
        return -1;
    }
    return fd;
}

static int watch_fd(int epoll_fd, int fd)
{
    struct epoll_event event = {.events = EPOLLIN, .data.fd = fd};
    if (epoll_ctl(epoll_fd, EPOLL_CTL_ADD, fd, &event) == -1) {
        perror("epoll_ctl");
        return -1;
    }
    return 0;
}

static int accept_connection(int listener)
{
    int peer = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
    if (peer == -1) {
        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ||
            errno == ECONNABORTED) {
            return 0;
        }
        perror("accept");
        return -1;
    }

    /* The setup build accepts and closes connections as a listener check. */
    close_descriptor(peer);
    return 0;
}

static int wait_for_connections(int epoll_fd, int listener, int signal_fd)
{
    struct epoll_event events[2];

    for (;;) {
        int count = epoll_wait(epoll_fd, events, 2, -1);
        if (count == -1) {
            if (errno == EINTR) {
                continue;
            }
            perror("epoll_wait");
            return -1;
        }

        for (int index = 0; index < count; ++index) {
            if (events[index].data.fd == signal_fd) {
                struct signalfd_siginfo signal_info;
                ssize_t length = read(signal_fd, &signal_info, sizeof(signal_info));
                if (length == (ssize_t)sizeof(signal_info)) {
                    return 0;
                }
                if (length == -1 && (errno == EINTR || errno == EAGAIN)) {
                    continue;
                }
                fputs("Could not read the shutdown signal\n", stderr);
                return -1;
            }
            if ((events[index].events & (EPOLLERR | EPOLLHUP)) != 0) {
                fputs("Listener failed while waiting for connections\n", stderr);
                return -1;
            }
            if (accept_connection(listener) == -1) {
                return -1;
            }
        }
    }
}

static int run_server(uint16_t port, const sigset_t *signals)
{
    int listener = open_listener(port);
    if (listener == -1) {
        return -1;
    }

    int result = -1;
    int signal_fd = signalfd(-1, signals, SFD_CLOEXEC | SFD_NONBLOCK);
    if (signal_fd == -1) {
        perror("signalfd");
        goto close_listener;
    }

    int epoll_fd = epoll_create1(EPOLL_CLOEXEC);
    if (epoll_fd == -1) {
        perror("epoll_create1");
        goto close_signal;
    }

    if (watch_fd(epoll_fd, signal_fd) == 0 && watch_fd(epoll_fd, listener) == 0) {
        printf("Sekret listening on 127.0.0.1:%u (setup listener)\n",
               (unsigned int)port);
        fflush(stdout);
        result = wait_for_connections(epoll_fd, listener, signal_fd);
    }

    close_descriptor(epoll_fd);
close_signal:
    close_descriptor(signal_fd);
close_listener:
    close_descriptor(listener);
    return result;
}

#endif

int server_run(uint16_t port)
{
    sigset_t signals;
    sigset_t previous_signals;
    if (sigemptyset(&signals) == -1 || sigaddset(&signals, SIGINT) == -1 ||
        sigaddset(&signals, SIGTERM) == -1) {
        perror("prepare shutdown signals");
        return -1;
    }

    /* Block these before starting threads so one event loop handles shutdown. */
    int error = pthread_sigmask(SIG_BLOCK, &signals, &previous_signals);
    if (error != 0) {
        fprintf(stderr, "Could not block shutdown signals: %s\n", strerror(error));
        return -1;
    }

    int result = run_server(port, &signals);
    error = pthread_sigmask(SIG_SETMASK, &previous_signals, NULL);
    if (error != 0) {
        fprintf(stderr, "Could not restore signal mask: %s\n", strerror(error));
        return -1;
    }
    return result;
}
