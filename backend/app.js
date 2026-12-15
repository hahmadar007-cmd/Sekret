const express = require('express');
const { ApiError, sendMessage, validName, validText } = require('./chat');

function createApp({ pool, chat, authenticate }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8kb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  app.post('/api/rooms/:room/messages', authenticate, async (req, res) => {
    const { room } = req.params;
    const { username } = req;
    const text = req.body?.text;
    if (!validName(username)) throw new ApiError(401, 'unauthorized');
    if (!validName(room) || !validText(text)) throw new ApiError(400, 'invalid_message');

    const member = await pool.query(
      `SELECT m.user_id, m.room_id FROM members m
       JOIN users u ON u.id = m.user_id JOIN rooms r ON r.id = m.room_id
       WHERE u.username = $1 AND r.name = $2`, [username, room]);
    if (!member.rowCount) throw new ApiError(403, 'not_a_member');

    const { user_id, room_id } = member.rows[0];
    const sequence = await sendMessage(chat, { username, room, text });
    // Delivery already happened. Never resend automatically on a storage failure.
    try {
      const result = await pool.query(
        `INSERT INTO messages (room_id, user_id, body, sequence)
         VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
        [room_id, user_id, text, sequence]);
      res.status(201).json({ ...result.rows[0], room, username, text, sequence });
    } catch {
      throw new ApiError(503, 'delivered_storage_unconfirmed');
    }
  });

  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'invalid_request' });
    }
    res.status(503).json({ error: 'service_unavailable' });
  });
  return app;
}

module.exports = { createApp };
