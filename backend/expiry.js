const net = require('node:net');
const { purgeExpired } = require('./conversations');

// One loopback control connection, independent of all chat users.
module.exports = function watchExpiry(pool, chat) {
  let socket,
    retry,
    stopped = false,
    running = false;
  async function sweep() {
    if (running || stopped) return;
    running = true;
    try {
      await purgeExpired(pool);
      await pool.query(
        "DELETE FROM transfers WHERE message_id IS NULL AND staged_at < now()-interval '30 minutes'",
      );
    } catch {
      console.error('Expiry cleanup failed');
    } finally {
      running = false;
    }
  }
  function connect() {
    const s = (socket = net.connect(chat.port, chat.host));
    let buf = Buffer.alloc(0);
    s.setTimeout(8000, () => s.destroy());
    s.on('connect', () => {
      const frame = Buffer.from('    WATCH EXPIRY');
      frame.writeUInt32BE(frame.length - 4);
      s.write(frame);
    });
    s.on('data', (data) => {
      buf = Buffer.concat([buf, data]);
      while (buf.length >= 4) {
        const len = buf.readUInt32BE();
        if (!len || len > 32) return s.destroy();
        if (buf.length < len + 4) return;
        const cmd = buf.toString('ascii', 4, 4 + len);
        if (cmd === 'EXPIRE') sweep();
        else if (cmd !== 'OK WATCH') return s.destroy();
        buf = buf.subarray(4 + len);
      }
    });
    s.on('error', () => s.destroy());
    s.on('close', () => {
      if (!stopped) retry = setTimeout(connect, 3000);
    });
  }
  sweep();
  connect();
  const fallback = setInterval(sweep, 60000);
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(fallback);
    socket.destroy();
  };
};
