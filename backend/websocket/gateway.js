'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const { ActiveSessionRegistry, ChatTcpSession, SessionError } = require('./connection');
const { formatWsError, isValidName } = require('./protocol');

const DEFAULT_WS_PATH = '/ws';
const DEFAULT_AUTH_TIMEOUT_MS = 5000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30000;
const DEFAULT_MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB
const DEFAULT_WS_MAX_PAYLOAD = 64 * 1024; // 64 KiB

/**
 * Safely sends a JSON payload over a WebSocket, enforcing backpressure limits.
 *
 * @param {WebSocket} ws
 * @param {object} payload
 * @param {number} maxBufferedAmount
 * @param {() => void} onSlowClient
 * @returns {boolean}
 */
function sendJson(ws, payload, maxBufferedAmount, onSlowClient) {
    if (ws.readyState !== WebSocket.OPEN) {
        return false;
    }
    if (ws.bufferedAmount > maxBufferedAmount) {
        onSlowClient();
        return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
}

/**
 * Checks whether the request URL attempts to pass a token in the query string.
 * Tokens must be sent in the initial JSON auth frame, never in URLs or logs.
 *
 * @param {string | undefined} rawUrl
 * @returns {boolean}
 */
function hasTokenInUrl(rawUrl) {
    if (!rawUrl || !rawUrl.includes('?')) return false;
    try {
        const parsed = new URL(rawUrl, 'http://localhost');
        return parsed.searchParams.has('token') || parsed.searchParams.has('jwt');
    } catch {
        return false;
    }
}

/**
 * Attaches the authenticated WebSocket gateway to an existing HTTP server.
 *
 * @param {object} options
 * @param {import('http').Server} options.server
 * @param {import('pg').Pool} [options.pool]
 * @param {object} [options.chat]
 * @param {(token: string) => Promise<{ userId: string|number, username: string }> | { userId: string|number, username: string }} options.verifyToken
 * @param {string} [options.path='/ws']
 * @param {string} [options.tcpHost]
 * @param {number} [options.tcpPort]
 * @param {number} [options.authTimeoutMs=5000]
 * @param {number} [options.heartbeatIntervalMs=30000]
 * @param {number} [options.maxBufferedAmount=1048576]
 * @param {number} [options.maxPayload=65536]
 * @param {ActiveSessionRegistry} [options.activeSessions]
 */
function attachWebSocketServer(options) {
    if (!options || !options.server) {
        throw new Error('attachWebSocketServer requires an existing HTTP server');
    }
    if (typeof options.verifyToken !== 'function') {
        throw new Error('attachWebSocketServer requires a verifyToken function');
    }

    const {
        server,
        pool,
        chat,
        verifyToken,
        path = DEFAULT_WS_PATH,
        tcpHost,
        tcpPort,
        authTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
        heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
        maxBufferedAmount = DEFAULT_MAX_BUFFERED_AMOUNT,
        maxPayload = DEFAULT_WS_MAX_PAYLOAD,
        activeSessions = new ActiveSessionRegistry()
    } = options;

    const wss = new WebSocketServer({
        server,
        path,
        maxPayload,
        verifyClient: ({origin})=>!process.env.PUBLIC_ORIGIN || origin===process.env.PUBLIC_ORIGIN
    });

    const clientState = new Map();

    const broadcastPresence = (room) => {
        if (!room) return;
        const online = activeSessions.getOnlineUsersInRoom(room);
        const payload = {
            type: 'presence',
            room,
            online,
            count: online.length
        };
        for (const [clientWs, meta] of clientState.entries()) {
            if (
                meta.presenceSubscribed &&
                meta.session &&
                !meta.session.closed &&
                meta.session.currentRoom === room
            ) {
                meta.send(payload);
            }
        }
    };

    const heartbeatTimer = heartbeatIntervalMs > 0
        ? setInterval(() => {
            for (const client of wss.clients) {
                if (client.isAlive === false) {
                    client.terminate();
                    continue;
                }
                client.isAlive = false;
                if (client.readyState === WebSocket.OPEN) {
                    client.ping();
                }
            }
        }, heartbeatIntervalMs)
        : null;

    if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') {
        heartbeatTimer.unref();
    }

    wss.on('connection', (ws, req) => {
        ws.isAlive = true;

        /** @type {ChatTcpSession | null} */
        let session = null;
        let authenticated = false;
        let authenticating = false;
        let cleanedUp = false;
        let registeredUsername = null;

        let authTimer = null, expiryTimer, windowStart=Date.now(), commands=0;
        let inFlight=0;

        const cleanup = () => {
            if (cleanedUp) return;
            cleanedUp = true;
            clearTimeout(expiryTimer);

            const previousRoom = session ? session.currentRoom : null;
            clientState.delete(ws);

            if (authTimer) {
                clearTimeout(authTimer);
                authTimer = null;
            }
            if (registeredUsername && session) {
                activeSessions.unregister(registeredUsername, session);
            }
            if (session && !session.closed) {
                session.close('client_disconnected');
            }
            session = null;
            if (previousRoom) {
                broadcastPresence(previousRoom);
            }
        };

        const send = (payload) => {
            return sendJson(ws, payload, maxBufferedAmount, () => {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.close(1008, 'slow_client');
                }
                cleanup();
            });
        };

        const meta = {
            presenceSubscribed: false,
            session: null,
            send
        };
        clientState.set(ws, meta);

        const rejectAndClose = (errorCode, message, closeCode = 1008) => {
            send(formatWsError(errorCode, message));
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                ws.close(closeCode, errorCode);
            }
            cleanup();
        };

        if (hasTokenInUrl(req && req.url)) {
            rejectAndClose(
                'token_in_url_forbidden',
                'Send authentication token in the initial JSON auth message, not in the URL'
            );
            return;
        }

        authTimer = setTimeout(() => {
            if (!authenticated && !cleanedUp) {
                rejectAndClose('auth_timeout', 'Authentication deadline exceeded');
            }
        }, authTimeoutMs);

        if (typeof authTimer.unref === 'function') {
            authTimer.unref();
        }

        ws.on('pong', () => {
            ws.isAlive = true;
        });

        ws.on('close', () => {
            cleanup();
        });

        ws.on('error', () => {
            cleanup();
        });

        ws.on('message', async (rawData, isBinary) => {
            if(Date.now()-windowStart>=10000){commands=0;windowStart=Date.now()}
            if(++commands>80 || inFlight>=16){ws.close(1008,'rate_limited');return}
            ++inFlight;
            try { await handle(rawData,isBinary) } finally {--inFlight}
        });
        async function handle(rawData,isBinary) {
            if (cleanedUp) return;
            if (isBinary) {
                send(formatWsError('invalid_json', 'Binary frames are not supported'));
                return;
            }

            let msg;
            try {
                msg = JSON.parse(rawData.toString('utf8'));
            } catch {
                send(formatWsError('invalid_json', 'Malformed JSON payload'));
                return;
            }

            if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
                send(formatWsError('invalid_message', 'Message must be a JSON object with a string type'));
                return;
            }

            if (!authenticated) {
                if (msg.type !== 'auth') {
                    rejectAndClose('unauthenticated', 'Authenticate before sending chat commands');
                    return;
                }
                if (authenticating) {
                    send(formatWsError('auth_in_progress', 'Authentication is already in progress'));
                    return;
                }
                if (typeof msg.token !== 'string' || msg.token.trim().length === 0) {
                    rejectAndClose('invalid_token', 'Missing authentication token');
                    return;
                }

                authenticating = true;
                try {
                    const verified = await verifyToken(msg.token);
                    if (cleanedUp) return;

                    if (
                        !verified ||
                        verified.userId === undefined ||
                        verified.userId === null ||
                        !isValidName(verified.username)
                    ) {
                        rejectAndClose('invalid_token', 'Token verification returned invalid user data');
                        return;
                    }

                    const username = verified.username;
                    const userId = String(verified.userId);

                    if (activeSessions.has(username)) {
                        rejectAndClose('duplicate_username', `User ${username} is already connected`);
                        return;
                    }

                    const newSession = new ChatTcpSession({
                        userId,
                        username,
                        pool,
                        chat,
                        tcpHost,
                        tcpPort,
                        onBroadcast: (broadcast) => {
                            if (cleanedUp) return;
                            send({
                                type: 'message',
                                room: broadcast.room,
                                sequence: String(broadcast.sequence),
                                username: broadcast.username,
                                text: broadcast.text
                            });
                        },
                        onDisconnect: (reason) => {
                            if (cleanedUp) return;
                            if (reason !== 'client_disconnected' && reason !== 'server_shutdown') {
                                send(formatWsError(reason, 'Chat server connection lost'));
                            }
                            if (ws.readyState === WebSocket.OPEN) {
                                ws.close(1011, reason);
                            }
                            cleanup();
                        }
                    });

                    session = newSession;
                    meta.session = newSession;
                    registeredUsername = username;
                    activeSessions.register(username, newSession);

                    await newSession.connect();
                    if (cleanedUp) return;

                    if(verified.exp)expiryTimer=setTimeout(()=>rejectAndClose('invalid_token','Session expired'),Math.max(0,verified.exp*1000-Date.now()));
                    authenticated = true;
                    authenticating = false;
                    if (authTimer) {
                        clearTimeout(authTimer);
                        authTimer = null;
                    }

                    send({
                        type: 'auth_ok',
                        userId,
                        username
                    });
                } catch (err) {
                    authenticating = false;
                    const code = err instanceof SessionError ? err.code : 'invalid_token';
                    const errMsg = err instanceof SessionError ? err.message : 'Invalid or expired token';
                    rejectAndClose(code, errMsg);
                }
                return;
            }

            // Authenticated command handling
            try {
                if (msg.type === 'join') {
                    if (msg.presence === true) {
                        meta.presenceSubscribed = true;
                    }
                    const previousRoom = session.currentRoom;
                    const room = await session.joinRoom(msg.room);
                    if (!cleanedUp) {
                        send({ type: 'joined', room });
                        if (previousRoom && previousRoom !== room) {
                            broadcastPresence(previousRoom);
                        }
                        broadcastPresence(room);
                    }
                    return;
                }

                if (msg.type === 'presence') {
                    meta.presenceSubscribed = true;
                    if (!cleanedUp && session.currentRoom) {
                        const online = activeSessions.getOnlineUsersInRoom(session.currentRoom);
                        send({
                            type: 'presence',
                            room: session.currentRoom,
                            online,
                            count: online.length
                        });
                    }
                    return;
                }

                if (msg.type === 'leave') {
                    const room = await session.leaveRoom();
                    if (!cleanedUp) {
                        send({ type: 'left', room });
                        broadcastPresence(room);
                    }
                    return;
                }

                if (msg.type === 'message') {
                    if(session.currentRoom?.startsWith('dm_')&&!require('../privacy').envelope(msg.text)){
                        send(formatWsError('invalid_message','Encrypted envelope required'));return;
                    }
                    await session.sendMessage(msg.text);
                    return;
                }

                send(formatWsError('unknown_message_type', `Unsupported message type: ${msg.type}`));
            } catch (err) {
                if (cleanedUp) return;
                const code = err instanceof SessionError ? err.code : 'internal_error';
                const errMsg = err && err.message ? err.message : 'Request failed';
                send(formatWsError(code, errMsg));
            }
        }
    });

    const close = () => {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
        }
        activeSessions.closeAll();
        return new Promise((resolve) => {
            for (const client of wss.clients) {
                client.terminate();
            }
            wss.close(() => resolve());
        });
    };

    wss.on('close', () => {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
        }
        activeSessions.closeAll();
    });

    return {
        wss,
        activeSessions,
        close
    };
}

module.exports = {
    attachWebSocketServer
};
