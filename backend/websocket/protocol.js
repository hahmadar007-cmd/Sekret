'use strict';

const MAX_FRAME_PAYLOAD = 640;
const MAX_MESSAGE_BYTES = 512;
const MAX_NAME_LENGTH = 32;
const NAME_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

class ProtocolError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.name = 'ProtocolError';
        this.code = code;
    }
}

/**
 * Validates a username or room name against the C server rules:
 * 1 to 32 ASCII letters, digits, underscores, or hyphens.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidName(value) {
    return typeof value === 'string' && NAME_REGEX.test(value);
}

/**
 * Validates chat message text against length and single-line framing rules.
 *
 * @param {unknown} text
 * @returns {{ ok: true, text: string } | { ok: false, error: string, message: string }}
 */
function validateMessageText(text) {
    if (typeof text !== 'string') {
        return { ok: false, error: 'invalid_message', message: 'Message text must be a string' };
    }
    if (text.length === 0 || text.trim().length === 0) {
        return { ok: false, error: 'empty_message', message: 'Message text cannot be empty' };
    }
    if (/[\r\n\0]/.test(text)) {
        return {
            ok: false,
            error: 'invalid_message',
            message: 'Message text cannot contain newline or null characters'
        };
    }
    const textBytes = Buffer.byteLength(text, 'utf8');
    if (textBytes > MAX_MESSAGE_BYTES) {
        return {
            ok: false,
            error: 'message_too_long',
            message: `Message exceeds ${MAX_MESSAGE_BYTES} bytes`
        };
    }
    const frameBytes = Buffer.byteLength(`MSG ${text}`, 'utf8');
    if (frameBytes > MAX_FRAME_PAYLOAD) {
        return {
            ok: false,
            error: 'message_too_long',
            message: `Encoded frame exceeds ${MAX_FRAME_PAYLOAD} bytes`
        };
    }
    return { ok: true, text };
}

/**
 * Encodes a UTF-8 command string into a 4-byte big-endian length-prefixed TCP frame.
 *
 * @param {string} payload
 * @returns {Buffer}
 */
function encodeTcpFrame(payload) {
    if (typeof payload !== 'string') {
        throw new ProtocolError('invalid_payload', 'TCP frame payload must be a string');
    }
    const payloadBuf = Buffer.from(payload, 'utf8');
    if (payloadBuf.length === 0 || payloadBuf.length > MAX_FRAME_PAYLOAD) {
        throw new ProtocolError(
            'invalid_frame_length',
            `TCP frame payload must be between 1 and ${MAX_FRAME_PAYLOAD} bytes`
        );
    }
    const frame = Buffer.allocUnsafe(4 + payloadBuf.length);
    frame.writeUInt32BE(payloadBuf.length, 0);
    payloadBuf.copy(frame, 4);
    return frame;
}

/**
 * Incremental decoder for 4-byte big-endian length-prefixed TCP frames.
 * Handles partial frames, multiple frames per chunk, and invalid frame lengths.
 */
class FrameDecoder {
    /**
     * @param {number} [maxPayload=MAX_FRAME_PAYLOAD]
     */
    constructor(maxPayload = MAX_FRAME_PAYLOAD) {
        this.maxPayload = maxPayload;
        this.buffer = Buffer.alloc(0);
    }

    /**
     * Appends a TCP chunk and returns all complete decoded UTF-8 frame strings.
     *
     * @param {Buffer} chunk
     * @returns {string[]}
     */
    push(chunk) {
        if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
            return [];
        }
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        const frames = [];

        while (this.buffer.length >= 4) {
            const length = this.buffer.readUInt32BE(0);
            if (length === 0 || length > this.maxPayload) {
                this.buffer = Buffer.alloc(0);
                throw new ProtocolError(
                    'invalid_frame_length',
                    `Invalid TCP frame length: ${length}`
                );
            }
            if (this.buffer.length < 4 + length) {
                break;
            }
            const payload = this.buffer.subarray(4, 4 + length).toString('utf8');
            this.buffer = this.buffer.subarray(4 + length);
            frames.push(payload);
        }

        return frames;
    }

    reset() {
        this.buffer = Buffer.alloc(0);
    }
}

/**
 * Parses a single decoded frame from the C chat server.
 *
 * Supported responses:
 * - OK USER
 * - OK JOIN <room>
 * - OK LEAVE
 * - ERR <code>
 * - MSG <room> <sequence> <username> <text>
 *
 * @param {string} raw
 */
function parseServerFrame(raw) {
    if (typeof raw !== 'string' || raw.length === 0) {
        return { type: 'unknown', raw };
    }
    if (raw === 'OK USER') {
        return { type: 'ok_user' };
    }
    if (raw === 'OK LEAVE') {
        return { type: 'ok_leave' };
    }
    if (raw.startsWith('OK JOIN ')) {
        const room = raw.slice('OK JOIN '.length);
        if (isValidName(room)) {
            return { type: 'ok_join', room };
        }
        return { type: 'unknown', raw };
    }
    if (raw.startsWith('ERR ')) {
        const code = raw.slice('ERR '.length).trim();
        return { type: 'err', code: code || 'unknown_error' };
    }
    if (raw.startsWith('MSG ')) {
        // Format: MSG <room> <sequence> <username> <text>
        const firstSpace = raw.indexOf(' ', 4);
        if (firstSpace === -1) return { type: 'unknown', raw };
        const secondSpace = raw.indexOf(' ', firstSpace + 1);
        if (secondSpace === -1) return { type: 'unknown', raw };
        const thirdSpace = raw.indexOf(' ', secondSpace + 1);
        if (thirdSpace === -1) return { type: 'unknown', raw };

        const room = raw.slice(4, firstSpace);
        const sequence = raw.slice(firstSpace + 1, secondSpace);
        const username = raw.slice(secondSpace + 1, thirdSpace);
        const text = raw.slice(thirdSpace + 1);

        if (!isValidName(room) || !/^\d+$/.test(sequence) || !isValidName(username)) {
            return { type: 'unknown', raw };
        }
        return { type: 'msg', room, sequence, username, text };
    }
    return { type: 'unknown', raw };
}

/**
 * Builds a structured WebSocket error payload.
 *
 * @param {string} error
 * @param {string} [message]
 */
function formatWsError(error, message) {
    const payload = { type: 'error', error };
    if (message) {
        payload.message = message;
    }
    return payload;
}

module.exports = {
    MAX_FRAME_PAYLOAD,
    MAX_MESSAGE_BYTES,
    MAX_NAME_LENGTH,
    NAME_REGEX,
    ProtocolError,
    isValidName,
    validateMessageText,
    encodeTcpFrame,
    FrameDecoder,
    parseServerFrame,
    formatWsError
};
