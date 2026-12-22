const express = require('express');
const { validName } = require('../chat');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_BIGINT = 9223372036854775807n;

function parsePositiveBigIntId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) {
    return null;
  }
  const parsed = BigInt(value);
  if (parsed < 1n || parsed > MAX_BIGINT) {
    return null;
  }
  return value;
}

function parsePagination(query = {}) {
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^[1-9]\d{0,2}$/.test(query.limit)) {
      return null;
    }
    const parsedLimit = Number(query.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
      return null;
    }
    limit = parsedLimit;
  }

  let before = null;
  if (query.before !== undefined) {
    before = parsePositiveBigIntId(query.before);
    if (before === null) {
      return null;
    }
  }

  return { limit, before };
}

function formatMessageRow(row) {
  return {
    id: String(row.id),
    room: row.room,
    username: row.username,
    text: row.text,
    sequence: String(row.sequence),
    created_at: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : String(row.created_at)
  };
}

function createHistoryRouter({ pool, authenticate }) {
  if (typeof authenticate !== 'function') {
    throw new Error('authenticate middleware is required');
  }

  const router = express.Router();

  router.get('/api/rooms/:room/messages', authenticate, async (req, res) => {
    const { room } = req.params;
    const { username } = req;

    if (!validName(username)) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    if (!validName(room)) {
      return res.status(400).json({ error: 'invalid_room' });
    }

    const pagination = parsePagination(req.query);
    if (!pagination) {
      return res.status(400).json({ error: 'invalid_pagination' });
    }

    if (!pool || typeof pool.query !== 'function') {
      return res.status(503).json({ error: 'database_unavailable' });
    }

    try {
      const member = await pool.query(
        `SELECT m.room_id
         FROM members m
         JOIN users u ON u.id = m.user_id
         JOIN rooms r ON r.id = m.room_id
         WHERE u.username = $1 AND r.name = $2
         LIMIT 1`,
        [username, room]
      );

      if (!member.rowCount) {
        return res.status(403).json({ error: 'not_a_member' });
      }

      const { room_id: roomId } = member.rows[0];
      const { limit, before } = pagination;

      const result = await pool.query(
        `SELECT m.id::text AS id,
                r.name AS room,
                u.username AS username,
                m.body AS text,
                m.sequence::text AS sequence,
                m.created_at AS created_at
         FROM messages m
         JOIN rooms r ON r.id = m.room_id
         JOIN users u ON u.id = m.user_id
         WHERE m.room_id = $1
           AND ($2::bigint IS NULL OR m.id < $2)
         ORDER BY m.id DESC
         LIMIT $3`,
        [roomId, before, limit + 1]
      );

      const hasMore = result.rows.length > limit;
      const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
      const messages = pageRows.reverse().map(formatMessageRow);
      const nextCursor = hasMore && messages.length > 0 ? messages[0].id : null;

      return res.status(200).json({
        room,
        messages,
        nextCursor
      });
    } catch {
      return res.status(503).json({ error: 'database_unavailable' });
    }
  });

  return router;
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parsePositiveBigIntId,
  parsePagination,
  createHistoryRouter
};
