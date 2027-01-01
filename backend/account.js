const bcrypt = require('bcryptjs');
const { randomBytes } = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const { ApiError, validName } = require('./chat');

function accounts(app, pool, auth, sessions) {
  function validPasswordInput(value) {
    return (
      typeof value === 'string' &&
      value.length >= 8 &&
      Buffer.byteLength(value) <= 72
    );
  }
  const sensitive = rateLimit({
    windowMs: 900000,
    limit: 8,
    message: { error: 'rate_limited' },
  });
  const revoke = (name) => sessions?.get(name)?.close('invalid_token');
  const dummy = bcrypt.hashSync(randomBytes(24).toString('hex'), 12);
  app.get('/api/auth/capabilities', (req, res) => res.json({ phone: false }));
  app.post('/api/auth/logout', auth, async (req, res) => {
    await pool.query(
      'UPDATE users SET session_epoch=session_epoch+1 WHERE id=$1',
      [req.userId],
    );
    revoke(req.username);
    res.json({ ok: true });
  });
  app.post('/api/auth/recovery-code', auth, sensitive, async (req, res) => {
    const {
      rows: [u],
    } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [
      req.userId,
    ]);
    if (
      !validPasswordInput(req.body?.password) ||
      !(await bcrypt.compare(req.body.password, u.password_hash))
    )
      throw new ApiError(400, 'invalid_credentials');
    const code = randomBytes(24).toString('base64url');
    const result = await pool.query(
      'UPDATE users SET recovery_hash=$1 WHERE id=$2 AND password_hash=$3',
      [await bcrypt.hash(code, 12), req.userId, u.password_hash],
    );
    if (!result.rowCount) throw new ApiError(409, 'retry');
    res.json({ code });
  });
  app.post('/api/auth/recover', sensitive, async (req, res) => {
    const { username, code, password } = req.body || {};
    if (
      !validName(username) ||
      typeof password !== 'string' ||
      password.length < 10 ||
      Buffer.byteLength(password) > 72 ||
      typeof code !== 'string' ||
      code.length !== 32
    )
      throw new ApiError(400, 'invalid_input');
    const {
      rows: [u],
    } = await pool.query(
      'SELECT id,recovery_hash FROM users WHERE username=$1',
      [username],
    );
    if (
      !(await bcrypt.compare(code, u?.recovery_hash || dummy)) ||
      !u?.recovery_hash
    )
      throw new ApiError(400, 'invalid_code');
    const result = await pool.query(
      `UPDATE users SET password_hash=$1, recovery_hash=NULL, session_epoch=session_epoch+1
    WHERE id=$2 AND recovery_hash=$3`,
      [await bcrypt.hash(password, 12), u.id, u.recovery_hash],
    );
    if (!result.rowCount) throw new ApiError(400, 'invalid_code');
    revoke(username);
    res.json({ ok: true });
  });
  app.post('/api/profile', auth, async (req, res) => {
    const { name, discoverable } = req.body || {};
    if (
      typeof name !== 'string' ||
      name.length > 48 ||
      typeof discoverable !== 'boolean'
    )
      throw new ApiError(400, 'invalid_input');
    await pool.query(
      'UPDATE users SET display_name=$2, discoverable=$3 WHERE id=$1',
      [req.userId, name.trim(), discoverable],
    );
    res.json({ ok: true });
  });
  app.get('/api/profile', auth, async (req, res) => {
    const {
      rows: [profile],
    } = await pool.query(
      'SELECT display_name AS name,discoverable,public_key AS key,recovery_hash IS NOT NULL AS recovery FROM users WHERE id=$1',
      [req.userId],
    );
    res.json(profile);
  });
  app.post('/api/identity', auth, sensitive, async (req, res) => {
    const { key, password } = req.body || {};
    if (
      typeof key !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=$/.test(key) ||
      Buffer.from(key, 'base64').length !== 32
    )
      throw new ApiError(400, 'invalid_input');
    const {
      rows: [u],
    } = await pool.query(
      'SELECT public_key,password_hash FROM users WHERE id=$1',
      [req.userId],
    );
    if (
      u.public_key &&
      (!validPasswordInput(password) ||
        !(await bcrypt.compare(password, u.password_hash)))
    )
      throw new ApiError(400, 'invalid_credentials');
    const r = await pool.query(
      `UPDATE users SET public_key=$2 WHERE id=$1 AND public_key IS NOT DISTINCT FROM $3 AND password_hash=$4`,
      [req.userId, key, u.public_key, u.password_hash],
    );
    if (!r.rowCount) throw new ApiError(409, 'key_changed');
    res.json({ key });
  });
  app.get('/api/rooms/:room/identity', auth, async (req, res) => {
    const {
      rows: [peer],
    } = await pool.query(
      `SELECT u.username,u.public_key AS key,me.public_key AS own FROM rooms r
   JOIN members a ON a.room_id=r.id AND a.user_id=$1 JOIN users me ON me.id=a.user_id
   JOIN members b ON b.room_id=r.id AND b.user_id<>$1 JOIN users u ON u.id=b.user_id
   WHERE r.name=$2 AND r.private_pair IS NOT NULL`,
      [req.userId, req.params.room],
    );
    if (!peer) throw new ApiError(403, 'not_a_member');
    res.json(peer);
  });
}
module.exports = accounts;
