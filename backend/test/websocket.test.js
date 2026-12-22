'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { WebSocket } = require('ws');

const { attachWebSocketServer } = require('../websocket/gateway');
const { FrameDecoder, encodeTcpFrame } = require('../websocket/protocol');

/**
 * In-process mock of the Sprint 1 C chat server implementing the 4-byte
 * big-endian length-prefixed framing protocol (USER, JOIN, LEAVE, MSG).
 * Supports injecting fragmented TCP frames and coalesced multi-frame reads.
 */
function createMockCServer() {
    const sockets = new Set();
    const users = new Map(); // username -> state
    const roomSequences = new Map(); // room -> number
    let fragmentBytes = 0; // when > 0, sends frames byte-by-byte / in small chunks
    let coalesceNextBroadcast = false;

    const server = net.createServer((socket) => {
        sockets.add(socket);
        const decoder = new FrameDecoder();
        const state = { socket, username: null, room: null };

        const writeFrame = (text) => {
            const frame = encodeTcpFrame(text);
            if (fragmentBytes > 0) {
                for (let i = 0; i < frame.length; i += fragmentBytes) {
                    socket.write(frame.subarray(i, i + fragmentBytes));
                }
            } else {
                socket.write(frame);
            }
        };

        socket.on('data', (chunk) => {
            let frames;
            try {
                frames = decoder.push(chunk);
            } catch {
                socket.destroy();
                return;
            }

            for (const cmd of frames) {
                if (cmd.startsWith('USER ')) {
                    const username = cmd.slice(5);
                    if (users.has(username)) {
                        writeFrame('ERR USERNAME_UNAVAILABLE');
                        continue;
                    }
                    state.username = username;
                    users.set(username, state);
                    writeFrame('OK USER');
                } else if (cmd.startsWith('JOIN ')) {
                    if (!state.username) {
                        writeFrame('ERR not_registered');
                        continue;
                    }
                    const room = cmd.slice(5);
                    state.room = room;
                    writeFrame(`OK JOIN ${room}`);
                } else if (cmd === 'LEAVE') {
                    if (!state.room) {
                        writeFrame('ERR not_in_room');
                        continue;
                    }
                    state.room = null;
                    writeFrame('OK LEAVE');
                } else if (cmd.startsWith('MSG ')) {
                    if (!state.username || !state.room) {
                        writeFrame('ERR not_in_room');
                        continue;
                    }
                    const text = cmd.slice(4);
                    const nextSeq = (roomSequences.get(state.room) || 0) + 1;
                    roomSequences.set(state.room, nextSeq);
                    const broadcast = `MSG ${state.room} ${nextSeq} ${state.username} ${text}`;

                    for (const peer of users.values()) {
                        if (peer.room === state.room) {
                            const frame = encodeTcpFrame(broadcast);
                            if (coalesceNextBroadcast) {
                                // Send two frames back-to-back in one write
                                const second = encodeTcpFrame(`MSG ${state.room} ${nextSeq + 1} ${state.username} ${text} #2`);
                                roomSequences.set(state.room, nextSeq + 1);
                                peer.socket.write(Buffer.concat([frame, second]));
                            } else if (fragmentBytes > 0) {
                                for (let i = 0; i < frame.length; i += fragmentBytes) {
                                    peer.socket.write(frame.subarray(i, i + fragmentBytes));
                                }
                            } else {
                                peer.socket.write(frame);
                            }
                        }
                    }
                    coalesceNextBroadcast = false;
                } else {
                    writeFrame('ERR unknown_command');
                }
            }
        });

        socket.on('close', () => {
            sockets.delete(socket);
            if (state.username && users.get(state.username) === state) {
                users.delete(state.username);
            }
        });

        socket.on('error', () => {});
    });

    return {
        server,
        users,
        sockets,
        setFragmentBytes(n) {
            fragmentBytes = n;
        },
        setCoalesceNextBroadcast(flag) {
            coalesceNextBroadcast = flag;
        },
        async start() {
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            return server.address().port;
        },
        disconnectAllClients() {
            for (const sock of sockets) {
                sock.destroy();
            }
        },
        async stop() {
            this.disconnectAllClients();
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

function createMockDb(memberships) {
    const insertedMessages = [];
    const pool = {
        async query(sql, params) {
            if (sql.includes('FROM members')) {
                const [userId, room] = params;
                const allowed = memberships.get(String(userId)) || new Set();
                return { rowCount: allowed.has(room) ? 1 : 0, rows: allowed.has(room) ? [{ '?column?': 1 }] : [] };
            }
            if (sql.includes('INSERT INTO messages')) {
                const [room, userId, body, sequence] = params;
                const row = {
                    id: insertedMessages.length + 1,
                    created_at: new Date().toISOString(),
                    sequence: String(sequence)
                };
                insertedMessages.push({
                    room,
                    userId: String(userId),
                    sequence: String(sequence),
                    body
                });
                return { rowCount: 1, rows: [row] };
            }
            throw new Error(`Unexpected SQL in mock pool: ${sql}`);
        }
    };
    return { pool, insertedMessages };
}

function connectWs(port) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        const queue = [];
        const waiters = [];

        ws.on('message', (data) => {
            const parsed = JSON.parse(data.toString('utf8'));
            if (waiters.length > 0) {
                const { resolve: res } = waiters.shift();
                res(parsed);
            } else {
                queue.push(parsed);
            }
        });

        ws.nextMessage = (timeoutMs = 2000) => {
            if (queue.length > 0) {
                return Promise.resolve(queue.shift());
            }
            return new Promise((res, rej) => {
                const timer = setTimeout(() => {
                    const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
                    if (idx !== -1) waiters.splice(idx, 1);
                    rej(new Error('Timed out waiting for WebSocket message'));
                }, timeoutMs);
                const wrappedResolve = (val) => {
                    clearTimeout(timer);
                    res(val);
                };
                waiters.push({ resolve: wrappedResolve });
            });
        };

        ws.sendJson = (obj) => ws.send(JSON.stringify(obj));

        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
    });
}

describe('WebSocket Gateway (Simulated C Server, Auth & DB)', () => {
    let mockC;
    let tcpPort;
    let httpServer;
    let wsPort;
    let gateway;
    let mockDb;
    let openClients;

    const TOKENS = new Map([
        ['token-alice', { userId: '1', username: 'alice' }],
        ['token-bob', { userId: '2', username: 'bob' }],
        ['token-charlie', { userId: '3', username: 'charlie' }]
    ]);

    beforeEach(async () => {
        openClients = [];
        mockC = createMockCServer();
        tcpPort = await mockC.start();

        const memberships = new Map([
            ['1', new Set(['os', 'lab'])],
            ['2', new Set(['os'])],
            ['3', new Set(['lab'])]
        ]);
        mockDb = createMockDb(memberships);

        httpServer = http.createServer();
        gateway = attachWebSocketServer({
            server: httpServer,
            pool: mockDb.pool,
            tcpHost: '127.0.0.1',
            tcpPort,
            authTimeoutMs: 500,
            heartbeatIntervalMs: 0,
            verifyToken: async (token) => {
                const user = TOKENS.get(token);
                if (!user) throw new Error('Invalid token');
                return user;
            }
        });

        await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
        wsPort = httpServer.address().port;
    });

    afterEach(async () => {
        for (const ws of openClients) {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                ws.terminate();
            }
        }
        await gateway.close();
        await new Promise((resolve) => httpServer.close(resolve));
        await mockC.stop();
    });

    async function authClient(token) {
        const ws = await connectWs(wsPort);
        openClients.push(ws);
        ws.sendJson({ type: 'auth', token });
        const ack = await ws.nextMessage();
        return { ws, ack };
    }

    it('1. Successful authentication', async () => {
        const { ack } = await authClient('token-alice');
        assert.deepEqual(ack, { type: 'auth_ok', userId: '1', username: 'alice' });
        assert.equal(mockC.users.has('alice'), true);
    });

    it('2. Invalid authentication is rejected', async () => {
        const ws = await connectWs(wsPort);
        openClients.push(ws);
        ws.sendJson({ type: 'auth', token: 'bad-token' });
        const err = await ws.nextMessage();
        assert.equal(err.type, 'error');
        assert.equal(err.error, 'invalid_token');
    });

    it('3. Successful room joining and leaving', async () => {
        const { ws } = await authClient('token-alice');
        ws.sendJson({ type: 'join', room: 'os' });
        const joined = await ws.nextMessage();
        assert.deepEqual(joined, { type: 'joined', room: 'os' });

        ws.sendJson({ type: 'leave' });
        const left = await ws.nextMessage();
        assert.deepEqual(left, { type: 'left', room: 'os' });
    });

    it('4. Unauthorized room joining is blocked', async () => {
        const { ws } = await authClient('token-bob');
        ws.sendJson({ type: 'join', room: 'lab' }); // bob is only in 'os'
        const err = await ws.nextMessage();
        assert.equal(err.type, 'error');
        assert.equal(err.error, 'not_a_member');
    });

    it('5. Sending and receiving messages persists once', async () => {
        const { ws } = await authClient('token-alice');
        ws.sendJson({ type: 'join', room: 'os' });
        await ws.nextMessage();

        ws.sendJson({ type: 'message', text: 'Hello everyone' });
        const msg = await ws.nextMessage();
        assert.deepEqual(msg, {
            type: 'message',
            room: 'os',
            sequence: '1',
            username: 'alice',
            text: 'Hello everyone'
        });

        // Wait briefly for DB insert after broadcast ack
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(mockDb.insertedMessages.length, 1);
        assert.deepEqual(mockDb.insertedMessages[0], {
            room: 'os',
            userId: '1',
            sequence: '1',
            body: 'Hello everyone'
        });
    });

    it('6. Two clients communicating in the same room', async () => {
        const { ws: alice } = await authClient('token-alice');
        const { ws: bob } = await authClient('token-bob');

        alice.sendJson({ type: 'join', room: 'os' });
        bob.sendJson({ type: 'join', room: 'os' });
        await alice.nextMessage();
        await bob.nextMessage();

        alice.sendJson({ type: 'message', text: 'Hi Bob' });
        const aliceRecv = await alice.nextMessage();
        const bobRecv = await bob.nextMessage();

        assert.equal(aliceRecv.text, 'Hi Bob');
        assert.equal(bobRecv.text, 'Hi Bob');
        assert.equal(bobRecv.username, 'alice');
        assert.equal(bobRecv.sequence, '1');
    });

    it('7. Room isolation prevents cross-room delivery', async () => {
        const { ws: alice } = await authClient('token-alice');
        const { ws: charlie } = await authClient('token-charlie');

        alice.sendJson({ type: 'join', room: 'os' });
        charlie.sendJson({ type: 'join', room: 'lab' });
        await alice.nextMessage();
        await charlie.nextMessage();

        alice.sendJson({ type: 'message', text: 'Secret OS msg' });
        const aliceRecv = await alice.nextMessage();
        assert.equal(aliceRecv.text, 'Secret OS msg');

        await assert.rejects(
            () => charlie.nextMessage(150),
            /Timed out waiting for WebSocket message/
        );
    });

    it('8. Invalid JSON returns structured error', async () => {
        const { ws } = await authClient('token-alice');
        ws.send('{not-valid-json');
        const err = await ws.nextMessage();
        assert.equal(err.type, 'error');
        assert.equal(err.error, 'invalid_json');
    });

    it('9. Oversized messages are rejected', async () => {
        const { ws } = await authClient('token-alice');
        ws.sendJson({ type: 'join', room: 'os' });
        await ws.nextMessage();

        ws.sendJson({ type: 'message', text: 'a'.repeat(513) });
        const err = await ws.nextMessage();
        assert.equal(err.type, 'error');
        assert.equal(err.error, 'message_too_long');
    });

    it('10. C server disconnection notifies client and closes cleanly', async () => {
        const { ws } = await authClient('token-alice');
        const closePromise = new Promise((resolve) => ws.once('close', resolve));

        mockC.disconnectAllClients();
        const err = await ws.nextMessage();
        assert.equal(err.type, 'error');
        assert.equal(err.error, 'tcp_disconnected');
        await closePromise;
    });

    it('11. Client cleanup frees username and closes TCP session', async () => {
        const { ws } = await authClient('token-alice');
        assert.equal(gateway.activeSessions.has('alice'), true);

        ws.close();
        await new Promise((r) => setTimeout(r, 50));

        assert.equal(gateway.activeSessions.has('alice'), false);
        assert.equal(mockC.users.has('alice'), false);

        // User can reconnect cleanly after cleanup
        const { ack } = await authClient('token-alice');
        assert.equal(ack.type, 'auth_ok');
    });

    it('12. Duplicate message prevention: receiver does not persist and repeated identical messages match once each', async () => {
        const { ws: alice } = await authClient('token-alice');
        const { ws: bob } = await authClient('token-bob');

        alice.sendJson({ type: 'join', room: 'os' });
        bob.sendJson({ type: 'join', room: 'os' });
        await alice.nextMessage();
        await bob.nextMessage();

        alice.sendJson({ type: 'message', text: 'ping' });
        alice.sendJson({ type: 'message', text: 'ping' });

        const a1 = await alice.nextMessage();
        const a2 = await alice.nextMessage();
        const b1 = await bob.nextMessage();
        const b2 = await bob.nextMessage();

        assert.equal(a1.sequence, '1');
        assert.equal(a2.sequence, '2');
        assert.equal(b1.sequence, '1');
        assert.equal(b2.sequence, '2');

        await new Promise((r) => setTimeout(r, 50));
        assert.equal(mockDb.insertedMessages.length, 2);
        assert.equal(mockDb.insertedMessages[0].sequence, '1');
        assert.equal(mockDb.insertedMessages[1].sequence, '2');
    });

    it('13. Fragmented TCP frames are reassembled properly', async () => {
        mockC.setFragmentBytes(1); // 1 byte per TCP write!
        const { ws } = await authClient('token-alice');
        ws.sendJson({ type: 'join', room: 'os' });
        const joined = await ws.nextMessage();
        assert.deepEqual(joined, { type: 'joined', room: 'os' });

        ws.sendJson({ type: 'message', text: 'fragmented' });
        const msg = await ws.nextMessage();
        assert.equal(msg.text, 'fragmented');
    });

    it('14. Multiple TCP frames in one read are all processed', async () => {
        const { ws: alice } = await authClient('token-alice');
        const { ws: bob } = await authClient('token-bob');

        alice.sendJson({ type: 'join', room: 'os' });
        bob.sendJson({ type: 'join', room: 'os' });
        await alice.nextMessage();
        await bob.nextMessage();

        mockC.setCoalesceNextBroadcast(true);
        alice.sendJson({ type: 'message', text: 'coalesced' });

        const b1 = await bob.nextMessage();
        const b2 = await bob.nextMessage();
        assert.equal(b1.text, 'coalesced');
        assert.equal(b2.text, 'coalesced #2');
    });

    it('15. Room presence tracks real connected sessions and isolates rooms', async () => {
        const { ws: alice } = await authClient('token-alice');
        alice.sendJson({ type: 'join', room: 'os', presence: true });
        assert.deepEqual(await alice.nextMessage(), { type: 'joined', room: 'os' });
        assert.deepEqual(await alice.nextMessage(), {
            type: 'presence',
            room: 'os',
            online: ['alice'],
            count: 1
        });

        const { ws: charlie } = await authClient('token-charlie');
        charlie.sendJson({ type: 'join', room: 'lab', presence: true });
        assert.deepEqual(await charlie.nextMessage(), { type: 'joined', room: 'lab' });
        assert.deepEqual(await charlie.nextMessage(), {
            type: 'presence',
            room: 'lab',
            online: ['charlie'],
            count: 1
        });

        const { ws: bob } = await authClient('token-bob');
        bob.sendJson({ type: 'join', room: 'os', presence: true });
        assert.deepEqual(await bob.nextMessage(), { type: 'joined', room: 'os' });
        assert.deepEqual(await bob.nextMessage(), {
            type: 'presence',
            room: 'os',
            online: ['alice', 'bob'],
            count: 2
        });
        assert.deepEqual(await alice.nextMessage(), {
            type: 'presence',
            room: 'os',
            online: ['alice', 'bob'],
            count: 2
        });

        bob.sendJson({ type: 'leave' });
        assert.deepEqual(await bob.nextMessage(), { type: 'left', room: 'os' });
        assert.deepEqual(await alice.nextMessage(), {
            type: 'presence',
            room: 'os',
            online: ['alice'],
            count: 1
        });
    });

    it('16. Simultaneous messages preserve room sequence order', async () => {
        const { ws: alice } = await authClient('token-alice');
        const { ws: bob } = await authClient('token-bob');

        alice.sendJson({ type: 'join', room: 'os' });
        bob.sendJson({ type: 'join', room: 'os' });
        await alice.nextMessage();
        await bob.nextMessage();

        alice.sendJson({ type: 'message', text: 'from-alice' });
        bob.sendJson({ type: 'message', text: 'from-bob' });

        const a1 = await alice.nextMessage();
        const a2 = await alice.nextMessage();
        const b1 = await bob.nextMessage();
        const b2 = await bob.nextMessage();

        assert.deepEqual([a1.sequence, a2.sequence], ['1', '2']);
        assert.deepEqual([b1.sequence, b2.sequence], ['1', '2']);
        assert.equal(a1.text, b1.text);
        assert.equal(a2.text, b2.text);
    });
});

