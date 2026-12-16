#include "room.h"

#include <pthread.h>
#include <string.h>

/*
 * RoomEntry structure:
 * Groups the shared Room structure (from common.h) together with the
 * per-room sequence counter. Wrapping Room inside RoomEntry lets us keep
 * common.h unchanged while tracking message numbers safely.
 */
typedef struct {
    Room room;
    uint64_t next_sequence;
} RoomEntry;

/*
 * Fixed-size array of RoomEntry structures (capacity = MAX_ROOMS).
 * Each slot index matches that room's ID (0 .. MAX_ROOMS - 1).
 * A mutex protects this shared array because the epoll thread calls
 * room_join/room_leave/room_snapshot while worker threads call
 * room_next_sequence.
 */
static RoomEntry g_rooms[MAX_ROOMS];
static pthread_mutex_t g_room_lock;
static bool g_initialized = false;

/*
 * Resets one room slot using a pointer (RoomEntry *entry) so we modify
 * the element directly inside the g_rooms array without copying the struct.
 */
static void reset_room_entry(RoomEntry *entry, int room_id)
{
    entry->room.id = room_id;
    entry->room.name[0] = '\0';
    memset(entry->room.member_ids, 0, sizeof(entry->room.member_ids));
    entry->room.member_count = 0;
    entry->room.active = false;
    entry->next_sequence = 1;
}

/*
 * Validates a room name string passed as a read-only char pointer.
 * Valid names are 1 to MAX_ROOM_NAME characters long and contain only
 * ASCII letters, digits, underscores, or hyphens.
 */
static bool is_valid_room_name(const char *name)
{
    if (name == NULL) {
        return false;
    }

    size_t length = strlen(name);
    if (length == 0 || length > MAX_ROOM_NAME) {
        return false;
    }

    for (size_t i = 0; i < length; ++i) {
        char ch = name[i];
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

/*
 * Searches the g_rooms array for an active room with the given name.
 * Returns a pointer to the matching RoomEntry, or NULL if none exists.
 * Caller must hold g_room_lock.
 */
static RoomEntry *find_room_by_name(const char *name)
{
    for (size_t i = 0; i < MAX_ROOMS; ++i) {
        if (g_rooms[i].room.active && strcmp(g_rooms[i].room.name, name) == 0) {
            return &g_rooms[i];
        }
    }
    return NULL;
}

/*
 * Finds the first unused slot in the g_rooms array so a new room can be created.
 * Returns a pointer to the slot, or NULL when all MAX_ROOMS slots are in use.
 * Caller must hold g_room_lock.
 */
static RoomEntry *find_inactive_room(void)
{
    for (size_t i = 0; i < MAX_ROOMS; ++i) {
        if (!g_rooms[i].room.active) {
            return &g_rooms[i];
        }
    }
    return NULL;
}

/*
 * Validates room_id against array bounds [0, MAX_ROOMS) and checks that
 * the slot is active. Returns a pointer to the RoomEntry, or NULL on error.
 * Caller must hold g_room_lock.
 */
static RoomEntry *get_active_room_by_id(int room_id)
{
    if (room_id < 0 || room_id >= MAX_ROOMS) {
        return NULL;
    }

    RoomEntry *entry = &g_rooms[room_id];
    if (!entry->room.active || entry->room.id != room_id) {
        return NULL;
    }
    return entry;
}

/*
 * Searches a Room's member_ids array for client id.
 * If found, writes the array position through pointer index_out and returns true.
 * Caller must hold g_room_lock.
 */
static bool find_member_index(const Room *room, ClientId id, size_t *index_out)
{
    if (room == NULL || id == 0) {
        return false;
    }

    for (size_t i = 0; i < room->member_count; ++i) {
        if (room->member_ids[i] == id) {
            if (index_out != NULL) {
                *index_out = i;
            }
            return true;
        }
    }
    return false;
}

/*
 * Checks whether client id is already listed in any active room.
 * Caller must hold g_room_lock.
 */
static bool is_client_in_any_room(ClientId id)
{
    for (size_t i = 0; i < MAX_ROOMS; ++i) {
        if (g_rooms[i].room.active &&
            find_member_index(&g_rooms[i].room, id, NULL)) {
            return true;
        }
    }
    return false;
}

int room_init(void)
{
    if (g_initialized) {
        return -1;
    }

    if (pthread_mutex_init(&g_room_lock, NULL) != 0) {
        return -1;
    }

    for (size_t i = 0; i < MAX_ROOMS; ++i) {
        reset_room_entry(&g_rooms[i], (int)i);
    }

    g_initialized = true;
    return 0;
}

int room_join(const char *name, ClientId id, int *room_id_out)
{
    if (!g_initialized || id == 0 || room_id_out == NULL ||
        !is_valid_room_name(name)) {
        return -1;
    }

    pthread_mutex_lock(&g_room_lock);

    /* A client may belong to only one room at a time. */
    if (is_client_in_any_room(id)) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    /* Reuse an existing named room, or allocate a free slot if needed. */
    RoomEntry *entry = find_room_by_name(name);
    if (entry == NULL) {
        entry = find_inactive_room();
        if (entry == NULL) {
            pthread_mutex_unlock(&g_room_lock);
            return -1;
        }

        size_t name_length = strlen(name);
        memcpy(entry->room.name, name, name_length + 1);
        entry->room.member_count = 0;
        entry->room.active = true;
        entry->next_sequence = 1;
    }

    /* Check array bounds before appending to member_ids. */
    if (entry->room.member_count >= MAX_CLIENTS) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    entry->room.member_ids[entry->room.member_count] = id;
    entry->room.member_count++;

    /* Return the room ID to the caller through the output pointer. */
    *room_id_out = entry->room.id;

    pthread_mutex_unlock(&g_room_lock);
    return 0;
}

int room_leave(int room_id, ClientId id)
{
    if (!g_initialized || id == 0) {
        return -1;
    }

    pthread_mutex_lock(&g_room_lock);

    RoomEntry *entry = get_active_room_by_id(room_id);
    if (entry == NULL) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    size_t member_index = 0;
    if (!find_member_index(&entry->room, id, &member_index)) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    /*
     * Shift remaining IDs left by one slot in member_ids so the array
     * stays contiguous and preserves join order. The named room remains
     * active so it retains its ID and sequence number until shutdown.
     */
    for (size_t i = member_index; i + 1 < entry->room.member_count; ++i) {
        entry->room.member_ids[i] = entry->room.member_ids[i + 1];
    }
    entry->room.member_count--;
    entry->room.member_ids[entry->room.member_count] = 0;

    pthread_mutex_unlock(&g_room_lock);
    return 0;
}

int room_snapshot(int room_id, Room *out)
{
    if (!g_initialized || out == NULL) {
        return -1;
    }

    pthread_mutex_lock(&g_room_lock);

    RoomEntry *entry = get_active_room_by_id(room_id);
    if (entry == NULL) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    /* Copy the Room structure into *out so workers use an isolated snapshot. */
    *out = entry->room;

    pthread_mutex_unlock(&g_room_lock);
    return 0;
}

int room_next_sequence(int room_id, uint64_t *sequence_out)
{
    if (!g_initialized || sequence_out == NULL) {
        return -1;
    }

    pthread_mutex_lock(&g_room_lock);

    RoomEntry *entry = get_active_room_by_id(room_id);
    if (entry == NULL) {
        pthread_mutex_unlock(&g_room_lock);
        return -1;
    }

    *sequence_out = entry->next_sequence;
    entry->next_sequence++;

    pthread_mutex_unlock(&g_room_lock);
    return 0;
}

void room_shutdown(void)
{
    if (!g_initialized) {
        return;
    }

    pthread_mutex_lock(&g_room_lock);
    for (size_t i = 0; i < MAX_ROOMS; ++i) {
        reset_room_entry(&g_rooms[i], (int)i);
    }
    g_initialized = false;
    pthread_mutex_unlock(&g_room_lock);

    pthread_mutex_destroy(&g_room_lock);
}
