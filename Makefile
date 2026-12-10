CC ?= cc
CFLAGS ?= -std=c11 -Wall -Wextra -Wpedantic -g
PYTHON ?= python3

CORE_SOURCES := server/main.c server/server.c
MODULE_SOURCES := server/network.c server/client.c server/room.c server/worker_pool.c
AVAILABLE_MODULES := $(wildcard $(MODULE_SOURCES))
HEADERS := $(wildcard server/*.h)

# The standalone listener stays buildable while teammates implement modules.
ifeq ($(words $(AVAILABLE_MODULES)),4)
MODE := chat
CHAT_FLAGS := -DSEKRET_CHAT_MODULES
SOURCES := $(CORE_SOURCES) $(MODULE_SOURCES)
else
MODE := setup
SOURCES := $(CORE_SOURCES)
endif

BUILD_BINARY := build/$(MODE)/sekret_server

.PHONY: all sekret_server check clean

all: sekret_server

sekret_server: $(BUILD_BINARY)
	@if ! cmp -s "$<" "$@"; then cp "$<" "$@"; fi

$(BUILD_BINARY): $(SOURCES) $(HEADERS) Makefile
	mkdir -p "$(@D)"
	$(CC) -D_GNU_SOURCE $(CPPFLAGS) $(CHAT_FLAGS) $(CFLAGS) -pthread $(LDFLAGS) $(SOURCES) $(LDLIBS) -o "$@"

check: sekret_server
	$(CC) -D_GNU_SOURCE -DSEKRET_CHAT_MODULES $(CPPFLAGS) $(CFLAGS) -pthread -fsyntax-only server/server.c $(AVAILABLE_MODULES)
	$(PYTHON) tests/smoke.py --mode $(MODE) ./sekret_server

clean:
	rm -rf build
	rm -f sekret_server
