#include "server.h"

#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>


#include "client.h"
#include "network.h"
#include "room.h"
#include "worker_pool.h"

#include <inttypes.h>

#define WORKER_COUNT 4
static ClientId expiry_listener;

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

    if (strcmp(command, "WATCH EXPIRY") == 0 && !client.username[0]) {
        if (expiry_listener && expiry_listener != id) {
            send_reply(id, "ERR BUSY");
            return;
        }
        expiry_listener = id;
        send_reply(id, "OK WATCH");
        return;
    }
    if (id == expiry_listener) return;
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

/* No database credentials in the daemon. The API rechecks absolute SQL deadlines. */
static void expiry_tick(void)
{
    if (expiry_listener) send_reply(expiry_listener, "EXPIRE");
}

static void handle_disconnect(ClientId id)
{
    if (id == expiry_listener) expiry_listener = 0;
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
        .on_expiry_tick = expiry_tick,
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
