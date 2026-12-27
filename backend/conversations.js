const { randomBytes } = require('node:crypto');
const { raw } = require('express');
const { rateLimit } = require('express-rate-limit');
const { validName, validText, ApiError } = require('./chat');

const maxRooms = 512; // server/common.h. Names stay allocated until shutdown.
const id = (value) =>
  typeof value === 'string' &&
  /^[1-9]\d{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
const opaque = () => randomBytes(14).toString('hex');

async function createRoom(pool, userId, name, peer) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Serialize the count and insert, including simultaneous A→B and B→A.
    await db.query('LOCK TABLE rooms IN SHARE ROW EXCLUSIVE MODE');
    let pair = null;
    if (peer) {
      const {
        rows: [other],
      } = await db.query(
        'SELECT id FROM users WHERE username=$1 AND id<>$2 AND (discoverable OR EXISTS (SELECT 1 FROM members mine JOIN members theirs USING(room_id) JOIN rooms r ON r.id=mine.room_id WHERE mine.user_id=$2 AND theirs.user_id=users.id AND r.private_pair IS NOT NULL))',
        [peer, userId],
      );
      if (!other) throw new ApiError(404, 'unknown_user');
      pair = [String(userId), String(other.id)].sort();
      const {
        rows: [existing],
      } = await db.query('SELECT id,name FROM rooms WHERE private_pair=$1', [
        pair.join(':'),
      ]);
      if (existing) {
        await db.query('COMMIT');
        return {
          room: { ...existing, type: 'private', displayName: peer },
          created: false,
        };
      }
    }
    const {
      rows: [{ count }],
    } = await db.query('SELECT count(*)::int FROM rooms');
    if (count >= maxRooms) throw new ApiError(409, 'room_capacity');
    const {
      rows: [room],
    } = await db.query(
      'INSERT INTO rooms(name,private_pair) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,name',
      [name, pair?.join(':')],
    );
    if (!room) throw new ApiError(409, 'room_taken');
    await db.query(
      'INSERT INTO members(user_id,room_id) SELECT unnest($1::bigint[]),$2',
      [pair || [userId], room.id],
    );
    await db.query('COMMIT');
    return {
      room: {
        ...room,
        type: peer ? 'private' : 'group',
        displayName: peer || name,
      },
      created: true,
    };
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

const listSql = `
SELECT r.id,r.name,COALESCE(peer.username,r.name) AS "displayName",
 CASE WHEN r.private_pair IS NULL THEN 'group' ELSE 'private' END AS type,
 me.pinned, latest.created_at AS "lastAt",
 CASE WHEN latest.id IS NULL THEN NULL
      WHEN latest.expires_at IS NOT NULL THEN 'Disappearing message'
      WHEN latest.filename IS NOT NULL OR latest.body LIKE '~file:%' THEN 'Attachment'
      WHEN r.private_pair IS NOT NULL THEN 'Private message'
      ELSE left(latest.body,90) END AS preview,
 (SELECT count(*)::int FROM messages m WHERE m.room_id=r.id AND m.id>me.read_through
    AND m.user_id<>$1 AND (m.expires_at IS NULL OR m.expires_at>now())) AS unread
FROM members me JOIN rooms r ON r.id=me.room_id
LEFT JOIN members partner ON partner.room_id=r.id AND partner.user_id<>$1 AND r.private_pair IS NOT NULL
LEFT JOIN users peer ON peer.id=partner.user_id
LEFT JOIN LATERAL (
 SELECT m.id,m.created_at,m.expires_at,m.body,i.filename FROM messages m
 LEFT JOIN shared_items i ON i.message_id=m.id
 WHERE m.room_id=r.id AND (m.expires_at IS NULL OR m.expires_at>now())
 ORDER BY m.id DESC LIMIT 1
) latest ON true
WHERE me.user_id=$1 ORDER BY me.pinned DESC,latest.id DESC NULLS LAST,r.name`;

function installConversations(app, pool, auth, sessions, deliver) {
  app.get('/api/rooms', auth, async (req, res) => {
    const { rows: rooms } = await pool.query(listSql, [req.userId]);
    const { rows: available } = await pool.query(
      `SELECT name FROM rooms r WHERE private_pair IS NULL
      AND NOT EXISTS(SELECT 1 FROM members WHERE room_id=r.id AND user_id=$1) ORDER BY name`,
      [req.userId],
    );
    res.json({ rooms, available });
  });
  app.get('/api/users/search', auth, async (req, res) => {
    if (!validName(req.query.q)) throw new ApiError(400, 'invalid_input');
    const { rows: users } = await pool.query(
      `SELECT username FROM users
      WHERE id<>$1 AND discoverable AND starts_with(lower(username),lower($2))
      ORDER BY (username=$2) DESC,username LIMIT 20`,
      [req.userId, req.query.q],
    );
    res.json({ users });
  });
  app.post('/api/rooms', auth, async (req, res) => {
    const name = req.body?.name;
    if (!validName(name) || /^dm_/i.test(name))
      throw new ApiError(400, 'invalid_room');
    const { room } = await createRoom(pool, req.userId, name);
    res.status(201).json({ room });
  });
  app.post('/api/conversations/private', auth, async (req, res) => {
    const peer = req.body?.username;
    if (!validName(peer) || peer === req.username)
      throw new ApiError(400, 'invalid_input');
    const { room, created } = await createRoom(
      pool,
      req.userId,
      'dm_' + opaque(),
      peer,
    );
    res.status(created ? 201 : 200).json({ room });
  });
  app.post('/api/rooms/:room/join', auth, async (req, res) => {
    const {
      rows: [room],
    } = await pool.query(
      'SELECT id,name FROM rooms WHERE name=$1 AND private_pair IS NULL',
      [req.params.room],
    );
    if (!room) throw new ApiError(404, 'unknown_room');
    await pool.query(
      `INSERT INTO members(user_id,room_id,read_through)
       VALUES($1,$2,COALESCE((SELECT max(id) FROM messages WHERE room_id=$2),0)) ON CONFLICT DO NOTHING`,
      [req.userId, room.id],
    );
    res.json({ room: { ...room, type: 'group', displayName: room.name } });
  });
  app.post('/api/rooms/:room/leave', auth, async (req, res) => {
    const result = await pool.query(
      `DELETE FROM members m USING rooms r WHERE m.user_id=$1
      AND m.room_id=r.id AND r.name=$2 AND r.private_pair IS NULL`,
      [req.userId, req.params.room],
    );
    if (!result.rowCount) throw new ApiError(403, 'not_a_member');
    const session = sessions?.get(req.username);
    if (session?.currentRoom === req.params.room) session.close('not_a_member');
    res.json({ left: true });
  });
  app.post('/api/rooms/:room/read', auth, async (req, res) => {
    if (!id(req.body?.through)) throw new ApiError(400, 'invalid_input');
    const result = await pool.query(
      `UPDATE members me SET read_through=GREATEST(read_through,m.id)
      FROM messages m JOIN rooms r ON r.id=m.room_id
      WHERE me.user_id=$1 AND r.name=$2 AND me.room_id=m.room_id AND m.id=$3`,
      [req.userId, req.params.room, req.body.through],
    );
    if (!result.rowCount) throw new ApiError(404, 'not_found');
    res.json({ read: true });
  });

  // Binary uploads are separate from normal JSON messages. Tokens stay in headers.
  const throttle = rateLimit({
    windowMs: 60000,
    limit: 30,
    keyGenerator: (req) => String(req.userId),
    message: { error: 'rate_limited' },
  });
  app.post(
    '/api/rooms/:room/items',
    auth,
    throttle,
    async (req, res, next) => {
      const {
        rows: [membership],
      } = await pool.query(
        `SELECT room_id FROM members JOIN rooms ON rooms.id=room_id
      WHERE name=$1 AND user_id=$2`,
        [req.params.room, req.userId],
      );
      if (!membership) throw new ApiError(403, 'not_a_member');
      if (process.env.HOSTED && req.is('application/octet-stream'))
        throw new ApiError(415, 'use_chunk_upload');
      req.roomId = membership.room_id;
      next();
    },
    raw({ type: 'application/octet-stream', limit: '5mb', inflate: false }),
    async (req, res) => {
      const binary = Buffer.isBuffer(req.body);
      const ttl = binary ? Number(req.get('X-Lifetime') || 0) : req.body?.ttl;
      if (![0, 30, 300, 3600, 86400].includes(ttl))
        throw new ApiError(400, 'invalid_input');
      let filename = null;
      if (binary) {
        filename = req.get('X-Filename') || '';
        if (!supportedFile(filename, req.body))
          throw new ApiError(415, 'unsupported_file');
      } else if (!ttl || !validText(req.body?.text))
        throw new ApiError(400, 'invalid_message');
      if (
        req.params.room.startsWith('dm_') &&
        (binary || !require('./privacy').envelope(req.body.text))
      )
        throw new ApiError(400, 'encryption_required');
      req.staged = true;
      const ref = '~sekret:' + opaque();
      await pool.query(
        `INSERT INTO shared_items(ref,user_id,room_id,filename,content,caption,ttl)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          ref,
          req.userId,
          req.roomId,
          filename,
          binary ? req.body : null,
          binary ? null : req.body.text,
          ttl,
        ],
      );
      require('./expiry').schedule(900);
      req.body = { text: ref };
      try {
        await deliver(req, res);
      } finally {
        if (ttl) require('./expiry').schedule(ttl);
      }
    },
  );
  app.get('/api/rooms/:room/files/:id', auth, async (req, res) => {
    if (!id(req.params.id)) throw new ApiError(400, 'invalid_input');
    const {
      rows: [file],
    } = await pool.query(
      `SELECT i.filename,i.content FROM shared_items i
      JOIN messages m ON m.id=i.message_id JOIN rooms r ON r.id=m.room_id
      JOIN members me ON me.room_id=r.id
      WHERE me.user_id=$1 AND r.name=$2 AND m.id=$3 AND i.filename IS NOT NULL
      AND (m.expires_at IS NULL OR m.expires_at>now())`,
      [req.userId, req.params.room, req.params.id],
    );
    if (!file) throw new ApiError(404, 'not_found');
    res
      .set({
        'Content-Disposition': 'attachment; filename="' + file.filename + '"',
        'X-Content-Type-Options': 'nosniff',
      })
      .type('application/octet-stream')
      .send(file.content);
  });
}

function supportedFile(name, data) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_ -]{0,90}\.(pdf|png|jpe?g)$/i.test(name))
    return false;
  const header = /\.pdf$/i.test(name)
    ? '255044462d'
    : /\.png$/i.test(name)
      ? '89504e470d0a1a0a'
      : 'ffd8ff';
  return data.toString('hex', 0, header.length / 2) === header;
}

async function purgeExpired(pool) {
  await pool.query('DELETE FROM messages WHERE expires_at <= now()');
  await pool.query(
    "DELETE FROM shared_items WHERE message_id IS NULL AND staged_at < now()-interval '15 minutes'",
  );
}
module.exports = { installConversations, purgeExpired };
