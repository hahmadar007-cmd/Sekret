#include "server.h"

#include <stdio.h>
#include <string.h>

#define DEFAULT_PORT 5555

static int parse_port(const char *text, uint16_t *out)
{
    unsigned int port = 0;

    while (*text != '\0') {
        if (*text < '0' || *text > '9') {
            return -1;
        }

        port = port * 10 + (unsigned int)(*text - '0');
        if (port > UINT16_MAX) {
            return -1;
        }
        ++text;
    }

    if (port == 0) {
        return -1;
    }

    *out = (uint16_t)port;
    return 0;
}

int main(int argc, char *argv[])
{
    uint16_t port = DEFAULT_PORT;

    if (argc == 2 && strcmp(argv[1], "--help") == 0) {
        printf("Usage: %s [port]\n", argv[0]);
        return 0;
    }

    if (argc > 2 || (argc == 2 && parse_port(argv[1], &port) != 0)) {
        fprintf(stderr, "Usage: %s [port from 1 to 65535]\n", argv[0]);
        return 1;
    }

    return server_run(port) == 0 ? 0 : 1;
}
