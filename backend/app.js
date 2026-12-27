const express = require('express');
const { ApiError, sendMessage, validName, validText } = require('./chat');
const { SessionError } = require('./websocket/connection');

function createApp({ pool, chat, authenticate, activeSessions, routes }) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.PUBLIC_ORIGIN) {
    app.set('trust proxy', 'loopback');
    app.use('/api', (req, res, next) => {
      if (
        !req.secure ||
        (req.get('origin') && req.get('origin') !== process.env.PUBLIC_ORIGIN)
      )
        return res.status(403).json({ error: 'invalid_origin' });
      next();
    });
  }
  app.use(
    '/api',
    require('express-rate-limit').rateLimit({
      windowMs: 60000,
      limit: 900,
      message: { error: 'rate_limited' },
    }),
  );
  app.use(express.json({ limit: '8kb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  if (routes) app.use(routes);
  require('./conversations').installConversations(
    app,
    pool,
    authenticate,
    activeSessions,
    deliver,
  );
  app.get('/api/rooms/:room/messages', authenticate, async (req, res) => {
    const { room } = req.params;
    const { before = null, limit = '50' } = req.query;
    const id = (v) =>
      typeof v === 'string' &&
      /^[1-9][0-9]{0,18}$/.test(v) &&
      BigInt(v) <= 9223372036854775807n;
    if (
      !validName(room) ||
      !id(limit) ||
      Number(limit) > 100 ||
      (before !== null && !id(before))
    )
      return res.status(400).json({ error: 'invalid_request' });
    const {
      rows: [member],
    } = await pool.query(
      `SELECT room_id FROM members JOIN rooms ON rooms.id=room_id
    WHERE user_id=$1 AND name=$2`,
      [req.userId, room],
    );
    if (!member) return res.status(403).json({ error: 'not_a_member' });
    const { rows } = await pool.query(
      `SELECT m.id,r.name AS room,u.username,m.body AS text,m.sequence,m.created_at,
    m.expires_at,i.filename,octet_length(i.content) AS bytes,i.caption,m.removed,t.meta,t.size,
    (SELECT max(b.read_through)>=m.id FROM members b WHERE b.room_id=m.room_id AND b.user_id<>m.user_id AND r.private_pair IS NOT NULL) AS seen,
    (SELECT string_agg(x.symbol,' ' ORDER BY x.user_id) FROM reactions x WHERE x.message_id=m.id) AS reactions
    FROM messages m JOIN rooms r ON r.id=m.room_id JOIN users u ON u.id=m.user_id
    LEFT JOIN shared_items i ON i.message_id=m.id LEFT JOIN transfers t ON t.message_id=m.id
    WHERE m.room_id=$1 AND (m.expires_at IS NULL OR m.expires_at>now()) AND ($2::bigint IS NULL OR m.id<$2) ORDER BY m.id DESC LIMIT $3`,
      [member.room_id, before, Number(limit) + 1],
    );
    const more = rows.length > Number(limit);
    if (more) rows.pop();
    res.json({
      room,
      messages: rows.reverse(),
      nextCursor: more ? rows[0].id : null,
    });
  });
  app.post('/api/rooms/:room/messages', authenticate, deliver);
  async function deliver(req, res) {
    const { room } = req.params;
    const { username } = req;
    const text = req.body?.text;
    if (!validName(username)) throw new ApiError(401, 'unauthorized');
    if (!validName(room) || !validText(text))
      throw new ApiError(400, 'invalid_message');

    const member = await pool.query(
      `SELECT m.user_id, m.room_id FROM members m
       JOIN users u ON u.id = m.user_id JOIN rooms r ON r.id = m.room_id
       WHERE u.username = $1 AND r.name = $2`,
      [username, room],
    );
    if (!member.rowCount) throw new ApiError(403, 'not_a_member');

    const { user_id, room_id } = member.rows[0];
    if (
      room.startsWith('dm_') &&
      !req.staged &&
      !require('./privacy').envelope(text)
    )
      throw new ApiError(400, 'encryption_required');

    // Prefer the persistent WebSocket TCP session when this user is already
    // registered with the C server so HTTP does not open a conflicting short-lived USER.
    if (
      activeSessions &&
      typeof activeSessions.sendThroughActiveSession === 'function'
    ) {
      try {
        const reused = await activeSessions.sendThroughActiveSession({
          username,
          room,
          text,
        });
        if (reused.handled) {
          const delivered = reused.delivered;
          return res.status(201).json({
            id: delivered.id,
            created_at: delivered.created_at,
            room: delivered.room,
            username: delivered.username,
            text: delivered.text,
            sequence: delivered.sequence,
          });
        }
      } catch (err) {
        if (
          err instanceof SessionError &&
          err.code === 'session_active_different_room'
        ) {
          throw new ApiError(409, 'websocket_session_active');
        }
        if (err instanceof SessionError && err.code === 'database_error') {
          throw new ApiError(503, 'delivered_storage_unconfirmed');
        }
        if (err instanceof SessionError) {
          const status =
            err.code === 'duplicate_username'
              ? 409
              : err.code === 'c_server_busy'
                ? 503
                : err.code === 'c_server_timeout'
                  ? 504
                  : 502;
          throw new ApiError(status, err.code);
        }
        throw err;
      }
    }

    const sequence = await sendMessage(chat, { username, room, text });
    // Delivery already happened. Never resend automatically on a storage failure.
    try {
      const result = await pool.query(
        `INSERT INTO messages (room_id, user_id, body, sequence)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
        [room_id, user_id, text, sequence],
      );
      res
        .status(201)
        .json({ ...result.rows[0], room, username, text, sequence });
    } catch {
      throw new ApiError(503, 'delivered_storage_unconfirmed');
    }
  }

  require('./activity')(app, pool, authenticate);
  require('./transfers')(app, pool, authenticate, deliver);
  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((err, req, res, next) => {
    if (err instanceof ApiError)
      return res.status(err.status).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'invalid_request' });
    }
    res.status(503).json({ error: 'service_unavailable' });
  });
  return app;
}

module.exports = { createApp };
