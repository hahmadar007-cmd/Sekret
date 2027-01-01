'use strict';

const { roomWrite } = require('../room-write');

const net = require('net');
const {
    FrameDecoder,
    ProtocolError,
    encodeTcpFrame,
    isValidName,
    parseServerFrame,
    validateMessageText
} = require('./protocol');

const DEFAULT_TCP_HOST = '127.0.0.1';
const DEFAULT_TCP_PORT = 5555;
const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5000;

class SessionError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.name = 'SessionError';
        this.code = code;
    }
}

/**
 * Maps C server ERR codes to structured WebSocket error codes.
 *
 * @param {string} code
 * @returns {string}
 */
function mapServerErrorCode(code) {
    const normalized = String(code || '').toLowerCase().replace(/\s+/g, '_');
    if (
        normalized === 'username_unavailable' ||
        normalized === 'user_taken' ||
        normalized.includes('username_unavailable') ||
        (normalized.includes('user') &&
            (normalized.includes('taken') || normalized.includes('dup') || normalized.includes('exists')))
    ) {
        return 'duplicate_username';
    }
    if (normalized === 'username_set' || normalized === 'set_username') {
        return 'already_registered';
    }
    if (
        normalized.includes('bad_room') ||
        normalized.includes('room_unavailable') ||
        normalized.includes('already_in_room')
    ) {
        return 'invalid_room';
    }
    if (normalized.includes('not_in_room')) {
        return 'not_in_room';
    }
    if (normalized.includes('busy')) {
        return 'c_server_busy';
    }
    if (normalized.includes('auth') || normalized.includes('register')) {
        return 'unauthenticated';
    }
    if (normalized.includes('full')) {
        return 'server_full';
    }
    return `c_server_${normalized || 'error'}`;
}

/**
 * Default PostgreSQL room membership check using users, rooms, and members tables.
 *
 * @param {import('pg').Pool} pool
 * @param {{ userId: string|number, username: string, room: string }} params
 * @returns {Promise<boolean>}
 */
async function defaultCheckMembership(pool, { userId, room }) {
    if (!pool || typeof pool.query !== 'function') {
        throw new SessionError('database_unavailable', 'PostgreSQL pool is not configured');
    }
    const result = await pool.query(
        `SELECT 1
         FROM members m
         JOIN users u ON u.id = m.user_id
         JOIN rooms r ON r.id = m.room_id
         WHERE m.user_id = $1 AND r.name = $2
         LIMIT 1`,
        [userId, room]
    );
    return result.rowCount > 0;
}

/**
 * Default PostgreSQL message persistence for an acknowledged C-server broadcast.
 *
 * @param {import('pg').Pool} pool
 * @param {{ userId: string|number, username: string, room: string, sequence: string, text: string }} params
 */
async function defaultPersistMessage(pool, { userId, room, sequence, text }) {
    if (!pool || typeof pool.query !== 'function') {
        throw new SessionError('database_unavailable', 'PostgreSQL pool is not configured');
    }
    // Match Qasim's messages schema: (room_id, user_id, body, sequence).
    // Sequence stays a string because the C server uses uint64.
    const result = await pool.query(
        `INSERT INTO messages (room_id, user_id, body, sequence)
         SELECT r.id, $2, $3, $4
         FROM rooms r
         WHERE r.name = $1
         RETURNING id, created_at, sequence`,
        [room, userId, text, String(sequence)]
    );
    if (!result.rowCount) {
        throw new SessionError('database_error', `Room ${room} was not found during message persistence`);
    }
    return result.rows[0];
}

/**
 * Tracks active authenticated WebSocket/TCP sessions by username so
 * duplicate logins are rejected and HTTP endpoints can reuse or detect conflicts.
 */
class ActiveSessionRegistry {
    constructor() {
        /** @type {Map<string, ChatTcpSession>} */
        this.sessions = new Map();
    }

    /**
     * @param {string} username
     * @returns {boolean}
     */
    has(username) {
        return this.sessions.has(username);
    }

    /**
     * @param {string} username
     * @returns {ChatTcpSession | undefined}
     */
    get(username) {
        return this.sessions.get(username);
    }

    /**
     * @param {string} username
     * @param {ChatTcpSession} session
     */
    register(username, session) {
        if (this.sessions.has(username)) {
            throw new SessionError('duplicate_username', `User ${username} already has an active session`);
        }
        this.sessions.set(username, session);
    }

    /**
     * @param {string} username
     * @param {ChatTcpSession} session
     */
    unregister(username, session) {
        if (this.sessions.get(username) === session) {
            this.sessions.delete(username);
        }
    }

    /**
     * Returns sorted usernames of active, non-closed sessions currently in a room.
     *
     * @param {string} room
     * @returns {string[]}
     */
    getOnlineUsersInRoom(room) {
        if (!room) return [];
        const users = [];
        for (const session of this.sessions.values()) {
            if (!session.closed && session.currentRoom === room) {
                users.push(session.username);
            }
        }
        return users.sort();
    }

    /**
     * Reusable helper for HTTP message submission (coordination with Qasim):
     * If the user has an active WebSocket TCP session in the target room,
     * sends through that persistent TCP connection instead of opening a conflicting
     * short-lived TCP connection.
     *
     * @param {{ username: string, room: string, text: string }} params
     */
    async sendThroughActiveSession({ username, room, text }) {
        const session = this.sessions.get(username);
        if (!session || session.closed) {
            return { handled: false, reason: 'no_active_session' };
        }
        if (session.currentRoom !== room) {
            throw new SessionError(
                'session_active_different_room',
                `User ${username} has an active WebSocket session in another room`
            );
        }
        const delivered = await session.sendMessage(text, room);
        return { handled: true, delivered };
    }

    closeAll() {
        for (const session of this.sessions.values()) {
            session.close('server_shutdown');
        }
        this.sessions.clear();
    }
}

/**
 * Persistent TCP session to the C chat server for one authenticated WebSocket client.
 * Serializes commands and pending message sends so repeated identical messages are
 * matched 1-to-1 with their C server broadcast acknowledgements before DB persistence.
 */
class ChatTcpSession {
    /**
     * @param {object} options
     * @param {string|number} options.userId
     * @param {string} options.username
     * @param {import('pg').Pool} [options.pool]
     * @param {object} [options.chat]
     * @param {string} [options.tcpHost]
     * @param {number} [options.tcpPort]
     * @param {number} [options.connectTimeoutMs]
     * @param {number} [options.commandTimeoutMs]
     * @param {(msg: { room: string, sequence: string, username: string, text: string }) => void} [options.onBroadcast]
     * @param {(reason: string, err?: Error) => void} [options.onDisconnect]
     */
    constructor(options) {
        this.userId = String(options.userId);
        this.username = options.username;
        this.pool = options.pool;
        this.chat = options.chat || {};
        this.tcpHost = options.tcpHost || this.chat.host || DEFAULT_TCP_HOST;
        this.tcpPort = options.tcpPort || this.chat.port || DEFAULT_TCP_PORT;
        this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
        this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
        this.onBroadcast = options.onBroadcast || (() => {});
        this.onDisconnect = options.onDisconnect || (() => {});

        this.socket = null;
        this.decoder = new FrameDecoder();
        this.registered = false;
        this.currentRoom = null;
        this.closed = false;

        /** @type {{ expect: string, match?: (frame: any) => boolean, resolve: (val: any) => void, reject: (err: Error) => void, timer: NodeJS.Timeout } | null} */
        this._pending = null;
        /** @type {Promise<any>} */
        this._opQueue = Promise.resolve();
    }

    /**
     * Connects to the C TCP server and completes `USER <username>` registration.
     */
    async connect() {
        if (this.closed) {
            throw new SessionError('session_closed', 'Session is already closed');
        }
        if (!isValidName(this.username)) {
            throw new SessionError('invalid_username', 'Username does not meet protocol rules');
        }

        await new Promise((resolve, reject) => {
            const socket = net.createConnection({ host: this.tcpHost, port: this.tcpPort });
            this.socket = socket;

            let settled = false;
            const connectTimer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    socket.destroy();
                    reject(new SessionError('c_server_timeout', 'Timed out connecting to chat server'));
                }
            }, this.connectTimeoutMs);

            const onConnectError = (err) => {
                clearTimeout(connectTimer);
                if (!settled) {
                    settled = true;
                    const code = err && err.code === 'ECONNREFUSED'
                        ? 'c_server_unavailable'
                        : 'tcp_error';
                    reject(new SessionError(code, err ? err.message : 'TCP connection failed'));
                }
            };

            socket.once('error', onConnectError);
            socket.once('connect', () => {
                clearTimeout(connectTimer);
                socket.removeListener('error', onConnectError);
                if (!settled) {
                    settled = true;
                    this._attachSocketListeners(socket);
                    resolve();
                }
            });
        });

        await this._enqueueCommand('ok_user', `USER ${this.username}`);
        this.registered = true;
    }

    /**
     * @param {net.Socket} socket
     */
    _attachSocketListeners(socket) {
        socket.on('data', (chunk) => {
            if (this.closed) return;
            let frames;
            try {
                frames = this.decoder.push(chunk);
            } catch (err) {
                const code = err instanceof ProtocolError ? err.code : 'protocol_error';
                this._failPending(new SessionError(code, err.message));
                this.close(code, err);
                return;
            }

            for (const raw of frames) {
                const parsed = parseServerFrame(raw);
                this._handleServerFrame(parsed);
            }
        });

        socket.on('error', (err) => {
            if (this.closed) return;
            const sessionErr = new SessionError('tcp_error', err.message || 'TCP socket error');
            this._failPending(sessionErr);
            this.close('tcp_error', sessionErr);
        });

        socket.on('close', () => {
            if (this.closed) return;
            const sessionErr = new SessionError('tcp_disconnected', 'Chat server closed TCP connection');
            this._failPending(sessionErr);
            this.close('tcp_disconnected', sessionErr);
        });
    }

    /**
     * @param {ReturnType<typeof parseServerFrame>} frame
     */
    _handleServerFrame(frame) {
        if (frame.type === 'msg') {
            this.onBroadcast({
                room: frame.room,
                sequence: frame.sequence,
                username: frame.username,
                text: frame.text
            });

            if (
                this._pending &&
                this._pending.expect === 'msg_ack' &&
                this._pending.match(frame)
            ) {
                const pending = this._pending;
                this._pending = null;
                clearTimeout(pending.timer);
                pending.resolve(frame);
            }
            return;
        }

        if (frame.type === 'err') {
            if (this._pending) {
                const pending = this._pending;
                this._pending = null;
                clearTimeout(pending.timer);
                pending.reject(
                    new SessionError(mapServerErrorCode(frame.code), `C server error: ${frame.code}`)
                );
            }
            return;
        }

        if (this._pending && frame.type === this._pending.expect) {
            if (!this._pending.match || this._pending.match(frame)) {
                const pending = this._pending;
                this._pending = null;
                clearTimeout(pending.timer);
                pending.resolve(frame);
                return;
            }
        }

        if (this._pending) {
            const pending = this._pending;
            this._pending = null;
            clearTimeout(pending.timer);
            pending.reject(
                new SessionError('unexpected_response', `Unexpected C server frame: ${frame.type}`)
            );
        }
    }

    /**
     * Serializes all TCP commands on this connection so pending acknowledgements
     * and repeated identical messages are matched deterministically.
     *
     * @template T
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    _serialize(fn) {
        const next = this._opQueue.then(fn, fn);
        this._opQueue = next.catch(() => {});
        return next;
    }

    /**
     * @param {string} expect
     * @param {string} command
     * @param {(frame: any) => boolean} [match]
     */
    _enqueueCommand(expect, command, match) {
        return this._serialize(() => this._sendAndWait(expect, command, match));
    }

    /**
     * @param {string} expect
     * @param {string} command
     * @param {(frame: any) => boolean} [match]
     */
    _sendAndWait(expect, command, match) {
        if (this.closed || !this.socket || this.socket.destroyed) {
            return Promise.reject(new SessionError('tcp_disconnected', 'TCP connection is closed'));
        }
        let wireFrame;
        try {
            wireFrame = encodeTcpFrame(command);
        } catch (err) {
            return Promise.reject(new SessionError(err.code || 'invalid_frame', err.message));
        }

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this._pending && this._pending.timer === timer) {
                    this._pending = null;
                    reject(new SessionError('c_server_timeout', `Timed out waiting for ${expect}`));
                }
            }, this.commandTimeoutMs);

            this._pending = { expect, match, resolve, reject, timer };

            this.socket.write(wireFrame, (err) => {
                if (err && this._pending && this._pending.timer === timer) {
                    this._pending = null;
                    clearTimeout(timer);
                    reject(new SessionError('tcp_error', err.message));
                }
            });
        });
    }

    /**
     * Verifies PostgreSQL membership and joins the requested room on the C server.
     *
     * @param {string} room
     */
    async joinRoom(room) {
        if (!this.registered) {
            throw new SessionError('unauthenticated', 'Session is not registered with chat server');
        }
        if (!isValidName(room)) {
            throw new SessionError('invalid_room', 'Invalid room name');
        }

        const checkMembership = typeof this.chat.checkMembership === 'function'
            ? (params) => this.chat.checkMembership(params)
            : (params) => defaultCheckMembership(this.pool, params);

        let isMember;
        try {
            isMember = await checkMembership({
                userId: this.userId,
                username: this.username,
                room
            });
        } catch (err) {
            if (err instanceof SessionError) throw err;
            throw new SessionError('database_error', err.message || 'Database membership check failed');
        }

        if (!isMember) {
            throw new SessionError('not_a_member', `User is not a member of room ${room}`);
        }

        await this._enqueueCommand(
            'ok_join',
            `JOIN ${room}`,
            (frame) => frame.room === room
        );
        this.currentRoom = room;
        return room;
    }

    /**
     * Leaves the active room on the C server.
     */
    async leaveRoom() {
        if (!this.registered) {
            throw new SessionError('unauthenticated', 'Session is not registered with chat server');
        }
        if (!this.currentRoom) {
            throw new SessionError('not_in_room', 'Client is not currently in a room');
        }
        const previousRoom = this.currentRoom;
        await this._enqueueCommand('ok_leave', 'LEAVE');
        this.currentRoom = null;
        return previousRoom;
    }

    /**
     * Sends a message through the persistent TCP session, waits for the matching
     * C-server broadcast acknowledgement, and persists it to PostgreSQL exactly once.
     *
     * @param {string} text
     */
    async sendMessage(text, expectedRoom = null) {
        if (!this.registered) {
            throw new SessionError('unauthenticated', 'Session is not registered with chat server');
        }
        const validation = validateMessageText(text);
        if (!validation.ok) {
            throw new SessionError(validation.error, validation.message);
        }

        return this._serialize(async () => {
            if (!this.currentRoom) {
                throw new SessionError('not_in_room', 'Join a room before sending messages');
            }
            const targetRoom = this.currentRoom;
            // Check after earlier joins/leaves have completed, inside the serialized command.
            if (expectedRoom !== null && targetRoom !== expectedRoom)
                throw new SessionError('session_active_different_room', 'Room changed');
            if (targetRoom.startsWith('dm_') && !require('../privacy').envelope(text) &&
                !(expectedRoom && /^~(sekret|file):[a-f0-9-]+$/.test(text)))
                throw new SessionError('invalid_message', 'Private envelope required');
            return roomWrite(targetRoom,
                () => new SessionError('c_server_busy', 'Room write queue full or expired'),
                async () => {
                    const ack = await this._sendAndWait(
                        'msg_ack',
                        `MSG ${validation.text}`,
                        (frame) =>
                            frame.room === targetRoom &&
                            frame.username === this.username &&
                            frame.text === validation.text
                    );

                    // Persist only after receiving the matching C server acknowledgement.
                    // Do not resend to the C server if database persistence fails.
                    const persist = typeof this.chat.saveMessage === 'function'
                        ? (params) => this.chat.saveMessage(params)
                        : (params) => defaultPersistMessage(this.pool, params);

                    let saved = null;
                    try {
                        saved = await persist({
                            userId: this.userId,
                            username: this.username,
                            room: ack.room,
                            sequence: ack.sequence,
                            text: ack.text
                        });
                    } catch (err) {
                        if (err instanceof SessionError) throw err;
                        throw new SessionError(
                            'database_error',
                            err.message || 'Message was delivered but database persistence failed'
                        );
                    }

                    return {
                        room: ack.room,
                        sequence: ack.sequence,
                        username: ack.username,
                        text: ack.text,
                        id: saved && saved.id,
                        created_at: saved && saved.created_at
                    };
                });

        });
    }

    /**
     * @param {Error} err
     */
    _failPending(err) {
        if (this._pending) {
            const pending = this._pending;
            this._pending = null;
            clearTimeout(pending.timer);
            pending.reject(err);
        }
    }

    /**
     * Cleanly closes the TCP socket, clears timers, and notifies disconnect listeners.
     *
     * @param {string} [reason='client_disconnected']
     * @param {Error} [err]
     */
    close(reason = 'client_disconnected', err) {
        if (this.closed) return;
        this.closed = true;
        this.registered = false;
        this.currentRoom = null;

        this._failPending(err || new SessionError(reason, 'Session closed'));

        if (this.socket) {
            this.socket.removeAllListeners();
            if (!this.socket.destroyed) {
                this.socket.destroy();
            }
            this.socket = null;
        }
        this.decoder.reset();
        this.onDisconnect(reason, err);
    }
}

module.exports = {
    DEFAULT_TCP_HOST,
    DEFAULT_TCP_PORT,
    SessionError,
    ActiveSessionRegistry,
    ChatTcpSession,
    mapServerErrorCode
};
