const { ApiError } = require('./chat');
const { rateLimit } = require('express-rate-limit');

// Signalling is transient. These events never carry chat messages or media.
module.exports = function activity(app, pool, auth) {
  const mail = new Map(),
    typing = new Map();
  const sweep = setInterval(() => {
    for (const [peer, events] of mail)
      if (events.at(-1).until < Date.now()) mail.delete(peer);
    for (const [id, until] of typing) if (until < Date.now()) typing.delete(id);
  }, 15000);
  sweep.unref();
  app.get('/api/events', auth, (req, res) => {
    const events = (mail.get(req.userId) || []).filter(
      (e) => e.until > Date.now(),
    );
    mail.delete(req.userId);
    res.json({ events });
  });
  app.get('/api/rtc', auth, (req, res) => {
    const iceServers = [];
    if (process.env.STUN_URL) iceServers.push({ urls: process.env.STUN_URL });
    if (process.env.TURN_URL && process.env.TURN_SECRET) {
      const username = Math.floor(Date.now() / 1000 + 3600) + ':' + req.userId;
      const credential = require('node:crypto')
        .createHmac('sha1', process.env.TURN_SECRET)
        .update(username)
        .digest('base64');
      iceServers.push({ urls: process.env.TURN_URL, username, credential });
    }
    res.json({ iceServers });
  });
  const limit = rateLimit({
    windowMs: 60000,
    limit: 160,
    keyGenerator: (req) => String(req.userId),
  });
  app.post('/api/rooms/:room/activity', auth, limit, async (req, res) => {
    const { kind, id, data } = req.body || {};
    const { rows } = await pool.query(
      `SELECT r.id,r.private_pair,m.user_id,u.username FROM rooms r JOIN members me ON me.room_id=r.id AND me.user_id=$1
    JOIN members m ON m.room_id=r.id JOIN users u ON m.user_id=u.id WHERE r.name=$2`,
      [req.userId, req.params.room],
    );
    if (!rows.length) throw new ApiError(403, 'not_a_member');
    const room = rows[0].id;
    if (kind === 'typing')
      typing.set(room + ':' + req.userId, Date.now() + 3500);
    else if (kind === 'pin' && typeof data === 'boolean')
      await pool.query(
        'UPDATE members SET pinned=$1 WHERE room_id=$2 AND user_id=$3',
        [data, room, req.userId],
      );
    else if (['remove', 'react'].includes(kind) && /^[1-9]\d{0,17}$/.test(id)) {
      if (kind === 'remove') {
        const result = await pool.query(
          `UPDATE messages SET removed=true,body='Deleted message' WHERE user_id=$1 AND room_id=$2 AND id=$3 AND NOT removed`,
          [req.userId, room, id],
        );
        if (!result.rowCount) throw new ApiError(403, 'not_allowed');
      } else {
        if (!['👍', '❤️', '😂', '👏', ''].includes(data))
          throw new ApiError(400, 'invalid_input');
        if (!data)
          await pool.query(
            'DELETE FROM reactions WHERE user_id=$1 AND message_id=$2',
            [req.userId, id],
          );
        else
          await pool.query(
            `INSERT INTO reactions(user_id,message_id,symbol)
      SELECT $1,id,$3 FROM messages WHERE id=$2 AND room_id=$4 AND NOT removed AND (expires_at IS NULL OR expires_at>now())
      ON CONFLICT (message_id,user_id) DO UPDATE SET symbol=excluded.symbol`,
            [req.userId, id, data, room],
          );
      }
    } else if (
      rows[0].private_pair &&
      ['offer', 'answer', 'hangup', 'decline'].includes(kind) &&
      typeof id === 'string' &&
      /^[0-9a-f-]{36}$/.test(id)
    ) {
      const peer = rows.find((x) => x.user_id !== req.userId);
      if (!peer) throw new ApiError(404, 'not_found');
      if (
        ['offer', 'answer'].includes(kind) &&
        (typeof data !== 'string' ||
          !data.startsWith('v=0') ||
          data.length > 7200)
      )
        throw new ApiError(400, 'invalid_input');
      const queue = mail.get(peer.user_id) || [];
      queue.push({
        kind,
        id,
        data,
        from: req.username,
        room: req.params.room,
        until: Date.now() + 30000,
      });
      mail.set(peer.user_id, queue.slice(-10));
    } else throw new ApiError(400, 'invalid_input');
    res.json({ ok: true });
  });
  app.get('/api/rooms/:room/typing', auth, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id,m.user_id,u.username FROM rooms r JOIN members me ON me.room_id=r.id AND me.user_id=$1
    JOIN members m ON m.room_id=r.id AND m.user_id<>$1 JOIN users u ON m.user_id=u.id WHERE r.name=$2`,
      [req.userId, req.params.room],
    );
    res.json({
      users: rows
        .filter((m) => typing.get(m.id + ':' + m.user_id) > Date.now())
        .map((m) => m.username),
    });
  });
};
