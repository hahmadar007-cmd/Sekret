#ifndef SEKRET_COMMON_H
#define SEKRET_COMMON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define MAX_CLIENTS 320
#define MAX_ROOMS 512
#define MAX_USERNAME 32
#define MAX_ROOM_NAME 32
#define MAX_MESSAGE 512
#define MAX_FRAME_PAYLOAD 640
#define NO_ROOM (-1)

/* Zero signals failure. IDs are never reused during a server run. */
typedef uint64_t ClientId;

typedef struct {
    ClientId id;
    int socket_fd;
    int room_id;
    bool active;
    char username[MAX_USERNAME + 1];
} Client;

typedef struct {
    int id;
    char name[MAX_ROOM_NAME + 1];
    ClientId member_ids[MAX_CLIENTS];
    size_t member_count;
    bool active;
} Room;

typedef struct {
    Room room; /* Membership at the time the message was accepted. */
    char sender[MAX_USERNAME + 1];
    char message[MAX_MESSAGE + 1];
} ChatJob;

typedef struct {
    ClientId (*on_connect)(int socket_fd);
    void (*on_frame)(ClientId id, const char *payload, size_t length);
    void (*on_disconnect)(ClientId id);
    void (*on_expiry_tick)(void);
} NetworkCallbacks;

typedef void (*ChatJobHandler)(const ChatJob *job);

#endif
