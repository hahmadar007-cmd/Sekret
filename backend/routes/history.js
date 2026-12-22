'use strict';

const express = require('express');
const { ApiError, validName } = require('../chat');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_BIGINT = 9223372036854775807n;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;

function parsePagination(query = {}) {
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !POSITIVE_INT_PATTERN.test(query.limit)) {
      throw new ApiError(400, 'invalid_pagination');
    }
    const parsed = Number(query.limit);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      throw new ApiError(400, 'invalid_pagination');
    }
    limit = parsed;
  }

  let before = null;
  if (query.before !== undefined) {
    if (typeof query.before !== 'string' || !POSITIVE_INT_PATTERN.test(query.before)) {
      throw new ApiError(400, 'invalid_pagination');
    }
    const parsed = BigInt(query.before);
    if (parsed < 1n || parsed > MAX_BIGINT) {
      throw new ApiError(400, 'invalid_pagination');
    }
    before = parsed.toString();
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
      : row.created_at
  };
}

function createHistoryRouter({ pool, authenticate }) {
  const router = express.Router();

  router.get('/api/rooms/:room/messages', authenticate, async (req, res) => {
    const { room } = req.params;
    const { username } = req;

    if (!validName(username)) throw new ApiError(401, 'unauthorized');
    if (!validName(room)) throw new ApiError(400, 'invalid_room');

    const { limit, before } = parsePagination(req.query);

    let member;
    try {
      member = await pool.query(
        `SELECT m.room_id
         FROM members m
         JOIN users u ON u.id = m.user_id
         JOIN rooms r ON r.id = m.room_id
         WHERE u.username = $1 AND r.name = $2
         LIMIT 1`,
        [username, room]
      );
    } catch {
      throw new ApiError(503, 'database_unavailable');
    }

    if (!member.rowCount) throw new ApiError(403, 'not_a_member');

    const roomId = member.rows[0].room_id;
    const fetchLimit = limit + 1;

    let result;
    try {
      if (before !== null) {
        result = await pool.query(
          `SELECT msg.id::text AS id,
                  r.name AS room,
                  u.username,
                  msg.body AS text,
                  msg.sequence::text AS sequence,
                  msg.created_at
           FROM messages msg
           JOIN rooms r ON r.id = msg.room_id
           JOIN users u ON u.id = msg.user_id
           WHERE msg.room_id = $1 AND msg.id < $2::bigint
           ORDER BY msg.id DESC
           LIMIT $3`,
          [roomId, before, fetchLimit]
        );
      } else {
        result = await pool.query(
          `SELECT msg.id::text AS id,
                  r.name AS room,
                  u.username,
                  msg.body AS text,
                  msg.sequence::text AS sequence,
                  msg.created_at
           FROM messages msg
           JOIN rooms r ON r.id = msg.room_id
           JOIN users u ON u.id = msg.user_id
           WHERE msg.room_id = $1
           ORDER BY msg.id DESC
           LIMIT $2`,
          [roomId, fetchLimit]
        );
      }
    } catch {
      throw new ApiError(503, 'database_unavailable');
    }

    const hasMore = result.rows.length > limit;
    const pageDesc = hasMore ? result.rows.slice(0, limit) : result.rows;
    const messages = pageDesc.reverse().map(formatMessageRow);
    const nextCursor = hasMore ? messages[0].id : null;

    res.status(200).json({ room, messages, nextCursor });
  });

  return router;
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  createHistoryRouter,
  parsePagination
};
