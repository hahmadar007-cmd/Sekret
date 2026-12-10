#include "client.h"

#include <string.h>

static Client g_clients[MAX_CLIENTS];
static ClientId g_next_client_id = 1;

static void reset_client(Client *client) {
    client->id = 0;
    client->socket_fd = -1;
    client->room_id = NO_ROOM;
    client->active = false;
    client->username[0] = '\0';
}

static Client *find_active_client(ClientId id) {
    if (id == 0) {
        return NULL;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_clients[i].active && g_clients[i].id == id) {
            return &g_clients[i];
        }
    }

    return NULL;
}

static bool is_valid_username(const char *username) {
    size_t length;

    if (username == NULL) {
        return false;
    }

    length = strlen(username);
    if (length == 0 || length > MAX_USERNAME) {
        return false;
    }

    for (size_t i = 0; i < length; ++i) {
        char ch = username[i];
        bool allowed = (ch >= 'a' && ch <= 'z') ||
                       (ch >= 'A' && ch <= 'Z') ||
                       (ch >= '0' && ch <= '9') ||
                       ch == '_' || ch == '-';
        if (!allowed) {
            return false;
        }
    }

    return true;
}

void client_init(void) {
    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        reset_client(&g_clients[i]);
    }
    g_next_client_id = 1;
}

ClientId client_add(int socket_fd) {
    if (socket_fd < 0) {
        return 0;
    }

    /* Reject duplicate registration of an already active socket descriptor. */
    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_clients[i].active && g_clients[i].socket_fd == socket_fd) {
            return 0;
        }
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (!g_clients[i].active) {
            ClientId id = g_next_client_id++;
            if (g_next_client_id == 0) {
                g_next_client_id = 1;
            }

            g_clients[i].id = id;
            g_clients[i].socket_fd = socket_fd;
            g_clients[i].room_id = NO_ROOM;
            g_clients[i].active = true;
            g_clients[i].username[0] = '\0';
            return id;
        }
    }

    return 0;
}

int client_get(ClientId id, Client *out) {
    Client *client;

    if (out == NULL) {
        return -1;
    }

    client = find_active_client(id);
    if (client == NULL) {
        return -1;
    }

    *out = *client;
    return 0;
}

int client_set_username(ClientId id, const char *username) {
    Client *client = find_active_client(id);
    size_t length;

    if (client == NULL || client->username[0] != '\0') {
        return -1;
    }

    if (!is_valid_username(username)) {
        return -1;
    }

    for (size_t i = 0; i < MAX_CLIENTS; ++i) {
        if (g_clients[i].active && strcmp(g_clients[i].username, username) == 0) {
            return -1;
        }
    }

    length = strlen(username);
    memcpy(client->username, username, length + 1);
    return 0;
}

int client_set_room(ClientId id, int room_id) {
    Client *client = find_active_client(id);

    if (client == NULL) {
        return -1;
    }

    if (room_id != NO_ROOM && room_id < 0) {
        return -1;
    }

    client->room_id = room_id;
    return 0;
}

void client_remove(ClientId id) {
    Client *client = find_active_client(id);

    if (client != NULL) {
        reset_client(client);
    }
}
