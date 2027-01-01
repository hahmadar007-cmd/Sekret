const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { validName } = require('./chat');

function createAuth(pool, secret, sessions) {
  if (!secret || secret.length < 32)
    throw Error('Set JWT_SECRET (32+ characters)');
  const dummy = bcrypt.hashSync(
    require('node:crypto').randomBytes(24).toString('hex'),
    12,
  );
  const app = require('express').Router();
  async function verifyToken(token) {
    const { sub, username, epoch, exp } = jwt.verify(token, secret, {
      algorithms: ['HS256'],
    });
    if (!validName(username) || !/^[0-9]+$/.test(sub))
      throw Error('Invalid identity');
    const result = await pool.query(
      'SELECT 1 FROM users WHERE id=$1 AND username=$2 AND session_epoch=$3',
      [sub, username, epoch],
    );
    if (!result.rowCount) throw Error('Unknown identity');
    return { userId: sub, username, exp };
  }
  async function authenticate(req, res, next) {
    try {
      const token = /^Bearer (\S+)$/.exec(req.get('authorization') || '')[1];
      Object.assign(req, await verifyToken(token));
    } catch {
      return res.status(401).json({ error: 'unauthorized' });
    }
    next();
  }
  const limit = (n) =>
    rateLimit({
      windowMs: 900000,
      limit: n,
      message: { error: 'rate_limited' },
    });
  function credentials(req, res, next) {
    const { username, password } = req.body || {};
    if (
      !validName(username) ||
      typeof password !== 'string' ||
      password.length < 8 ||
      Buffer.byteLength(password) > 72
    )
      return res.status(400).json({ error: 'invalid_input' });
    next();
  }
  app.post('/api/auth/register', limit(5), credentials, async (req, res) => {
    const { username, password } = req.body;
    const hash = await bcrypt.hash(password, 12);
    // New users join the public general room only.
    const result = await pool.query(
      `WITH u AS (
    INSERT INTO users(username,password_hash) VALUES ($1,$2)
    ON CONFLICT DO NOTHING RETURNING id,username
  ), membership AS (
    INSERT INTO members(user_id,room_id) SELECT u.id,r.id FROM u,rooms r WHERE r.name='general'
  ) SELECT * FROM u`,
      [username, hash],
    );
    if (!result.rowCount)
      return res.status(409).json({ error: 'username_taken' });
    res.status(201).json({ user: result.rows[0] });
  });
  app.post('/api/auth/login', limit(10), credentials, async (req, res) => {
    const { username, password } = req.body;
    const {
      rows: [u],
    } = await pool.query(
      'SELECT id,password_hash,session_epoch FROM users WHERE username=$1',
      [username],
    );
    if (!(await bcrypt.compare(password, u?.password_hash || dummy)) || !u)
      return res.status(401).json({ error: 'invalid_credentials' });
    const token = jwt.sign(
      { sub: String(u.id), username, epoch: u.session_epoch },
      secret,
      {
        expiresIn: '1h',
        algorithm: 'HS256',
      },
    );
    res.json({ token, user: { id: u.id, username } });
  });
  app.get('/api/auth/me', authenticate, async (req, res) => {
    const {
      rows: [user],
    } = await pool.query('SELECT id,username FROM users WHERE id=$1', [
      req.userId,
    ]);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    res.json({ user });
  });

  require('./account')(app, pool, authenticate, sessions);
  return { verifyToken, authenticate, routes: app };
}
module.exports = { createAuth };
