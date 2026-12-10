#ifndef SEKRET_ROOM_H
#define SEKRET_ROOM_H

#include "common.h"

/* Named rooms retain their IDs until shutdown. Sequence numbers start at 1. */
int room_init(void);
int room_join(const char *name, ClientId id, int *room_id_out);
int room_leave(int room_id, ClientId id);
int room_snapshot(int room_id, Room *out);
int room_next_sequence(int room_id, uint64_t *sequence_out);
void room_shutdown(void);

#endif
