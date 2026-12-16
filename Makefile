CC ?= cc
CFLAGS ?= -std=c11 -Wall -Wextra -Wpedantic -g
PYTHON ?= python3

CORE_SOURCES := server/main.c server/server.c
MODULE_SOURCES := server/network.c server/client.c server/room.c server/worker_pool.c
HEADERS := $(wildcard server/*.h)
SOURCES := $(CORE_SOURCES) $(MODULE_SOURCES)
BUILD_BINARY := build/chat/sekret_server

.PHONY: all sekret_server check clean

all: sekret_server

sekret_server: $(BUILD_BINARY)
	@if ! cmp -s "$<" "$@"; then cp "$<" "$@"; fi

$(BUILD_BINARY): $(SOURCES) $(HEADERS) Makefile
	mkdir -p "$(@D)"
	$(CC) -D_GNU_SOURCE $(CPPFLAGS) $(CFLAGS) -pthread $(LDFLAGS) $(SOURCES) $(LDLIBS) -o "$@"

check: sekret_server
	$(PYTHON) tests/smoke.py ./sekret_server

clean:
	rm -rf build
	rm -f sekret_server
