const { randomUUID, createHash } = require('node:crypto');
const { raw } = require('express');
const { ApiError } = require('./chat');
const { envelope } = require('./privacy');
const unit = 262144;
function check(ok, status = 400) {
  if (!ok) throw new ApiError(status, 'invalid_transfer');
}
function signature(name, buf) {
  const ext = name.split('.').pop().toLowerCase();
  const h = buf.toString('hex', 0, 8);
  return {
    png: h === '89504e470d0a1a0a',
    jpg: h.startsWith('ffd8ff'),
    jpeg: h.startsWith('ffd8ff'),
    pdf: h.startsWith('255044462d'),
    webm: h.startsWith('1a45dfa3'),
    mp4: h.slice(8) === '66747970',
    ogg: h.startsWith('4f676753'),
    txt: !buf.includes(0),
  }[ext];
}
module.exports = function transfers(app, pool, auth, deliver) {
  const path = '/api/rooms/:room/transfers';
  async function member(req, res, next) {
    const {
      rows: [room],
    } = await pool.query(
      `SELECT id,private_pair FROM rooms JOIN members ON id=room_id WHERE name=$1 AND user_id=$2`,
      [req.params.room, req.userId],
    );
    check(room, 403);
    req.target = room;
    next();
  }
  app.post(path, auth, member, async (req, res) => {
    const { size, ttl, meta } = req.body || {};
    check(
      Number.isSafeInteger(size) &&
        size > 0 &&
        size <= 33554432 &&
        [0, 30, 300, 3600, 86400].includes(ttl),
    );
    check(
      req.target.private_pair
        ? envelope(meta)
        : typeof meta === 'string' &&
            /^[a-zA-Z0-9_-]{1,90}\.(png|jpe?g|txt|pdf|mp4|webm|ogg)$/i.test(
              meta,
            ),
    );
    const db = await pool.connect(),
      ref = '~file:' + randomUUID();
    try {
      await db.query('BEGIN');
      await db.query('LOCK TABLE transfers IN SHARE ROW EXCLUSIVE MODE');
      const {
        rows: [quota],
      } = await db.query(
        `SELECT sum(size) AS total,sum(size) FILTER (WHERE user_id=$1) AS mine,
    count(*) FILTER (WHERE user_id=$1 AND message_id IS NULL) AS pending,count(*) FILTER (WHERE user_id=$1) AS files FROM transfers`,
        [req.userId],
      );
      check(
        Number(quota.mine) + size <= 134217728 &&
          Number(quota.total) + size <=
            (process.env.HOSTED ? 201326592 : 1073741824) &&
          quota.pending < 4 &&
          quota.files < 500,
        429,
      );
      await db.query(
        'INSERT INTO transfers(ref,user_id,room_id,size,meta,ttl) VALUES($1,$2,$3,$4,$5,$6)',
        [ref, req.userId, req.target.id, size, meta, ttl],
      );
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
    require('./expiry').schedule(1800);
    res.status(201).json({ ref });
  });
  const owned = (req) => [req.params.ref, req.userId, req.target.id];
  const where =
    'ref=$1 AND user_id=$2 AND room_id=$3 AND message_id IS NULL AND NOT sending';
  app.post(
    path + '/:ref/part/:part',
    auth,
    member,
    raw({ type: 'application/octet-stream', limit: 262200, inflate: false }),
    async (req, res) => {
      const {
        rows: [file],
      } = await pool.query(
        'SELECT * FROM transfers WHERE ' + where,
        owned(req),
      );
      check(file, 404);
      const n = Number(req.params.part),
        data = req.body;
      check(
        Number.isInteger(n) &&
          n >= 0 &&
          n < Math.ceil(file.size / unit) &&
          Buffer.isBuffer(data),
      );
      check(
        data.length ===
          Math.min(unit, file.size - unit * n) +
            (req.target.private_pair ? 44 : 0),
      );
      if (n === 0 && !req.target.private_pair)
        check(signature(file.meta, data), 415);
      const digest = createHash('sha256').update(data).digest('hex');
      check(digest === req.get('X-Digest'));
      await pool.query(
        'INSERT INTO parts(ref,part,data,digest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [file.ref, n, data, digest],
      );
      res.json({ digest });
    },
  );
  app.post(path + '/:ref/cancel', auth, member, async (req, res) => {
    await pool.query('DELETE FROM transfers WHERE ' + where, owned(req));
    res.json({ ok: true });
  });
  app.post(path + '/:ref/finish', auth, member, async (req, res) => {
    const result = await pool.query(
      'UPDATE transfers SET sending=true WHERE ' +
        where +
        ' AND (SELECT count(*) FROM parts p WHERE p.ref=transfers.ref)=ceil(size/262144.0) RETURNING ttl',
      owned(req),
    );
    check(result.rowCount, 409);
    req.staged = true;
    req.body = { text: req.params.ref };
    try {
      await deliver(req, res);
    } finally {
      if (result.rows[0].ttl) require('./expiry').schedule(result.rows[0].ttl);
    }
  });
  app.get(path + '/:ref/part/:part', auth, member, async (req, res) => {
    const {
      rows: [part],
    } = await pool.query(
      `SELECT data,digest FROM parts p JOIN transfers t USING(ref)
     JOIN messages m ON m.id=t.message_id WHERE t.room_id=$1 AND t.ref=$2 AND p.part=$3
     AND NOT m.removed AND (m.expires_at IS NULL OR m.expires_at>now())`,
      [req.target.id, req.params.ref, req.params.part],
    );
    check(part, 404);
    res
      .set({
        'X-Digest': part.digest,
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'attachment',
      })
      .type('application/octet-stream')
      .send(part.data);
  });
};
