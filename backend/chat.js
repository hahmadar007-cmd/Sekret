const net = require('node:net');

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function validName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(value);
}

function validText(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    !/[\0\r\n]/.test(value) && Buffer.byteLength(value) <= 512 &&
    Buffer.from(value).toString() === value;
}

// One short-lived client per HTTP send. The daemon owns room sequencing.
function sendMessage({ host, port, timeoutMs }, { username, room, text }) {
  if (!validName(username) || !validName(room) || !validText(text)) {
    throw new ApiError(400, 'invalid_message');
  }
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let pending = Buffer.alloc(0);
    let phase = 'user';
    // A single deadline also covers connection setup and unrelated broadcasts.
    const timer = setTimeout(() => fail(504, 'chat_timeout'), timeoutMs);

    function finish(error, sequence) {
      if (phase === 'done') return;
      phase = 'done';
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(sequence);
    }
    function fail(status, code) {
      finish(new ApiError(status, code));
    }
    function write(command) {
      const frame = Buffer.alloc(4 + Buffer.byteLength(command));
      frame.writeUInt32BE(frame.length - 4);
      frame.write(command, 4);
      socket.write(frame);
    }
    function receive(reply) {
      if (reply === 'ERR USERNAME_UNAVAILABLE') return fail(409, 'username_busy');
      if (reply === 'ERR BUSY' || reply === 'ERR ROOM_UNAVAILABLE') {
        return fail(503, 'chat_busy');
      }
      if (phase === 'user' && reply === 'OK USER') {
        phase = 'join';
        return write('JOIN ' + room);
      }
      if (phase === 'join' && reply === 'OK JOIN ' + room) {
        phase = 'message';
        return write('MSG ' + text);
      }
      const match = /^MSG ([\w-]+) ([1-9]\d*) ([\w-]+) (.+)$/s.exec(reply);
      if (match && match[1] === room) {
        if (match[3] !== username) return; // Another member spoke first.
        if (phase === 'message' && match[4] === text) return finish(null, match[2]);
      }
      fail(502, 'invalid_chat_reply');
    }

    socket.on('connect', () => write('USER ' + username));
    socket.on('error', () => fail(503, 'chat_unavailable'));
    socket.on('close', () => {
      if (phase !== 'done') fail(503, 'chat_unavailable');
    });
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (!socket.destroyed && pending.length >= 4) {
        const size = pending.readUInt32BE();
        if (!size || size > 640) return fail(502, 'invalid_chat_reply');
        if (pending.length < size + 4) return;
        const payload = pending.subarray(4, size + 4);
        pending = pending.subarray(size + 4);
        if (!require('node:buffer').isUtf8(payload)) return fail(502, 'invalid_chat_reply');
        receive(payload.toString());
      }
    });
  });
}

module.exports = { ApiError, sendMessage, validName, validText };
