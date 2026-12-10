#ifndef SEKRET_CLIENT_H
#define SEKRET_CLIENT_H

#include "common.h"

/*
 * Only the event-loop thread calls the registry. The networking module owns
 * socket closure. A new client starts with an empty username and NO_ROOM.
 */
void client_init(void);
ClientId client_add(int socket_fd);
int client_get(ClientId id, Client *out);
int client_set_username(ClientId id, const char *username);
int client_set_room(ClientId id, int room_id);
void client_remove(ClientId id);

#endif
