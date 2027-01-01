// Caddy preserves Host. Vite preview forwards it for local development too.
function allowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // CLI and same-origin GETs still need authentication.
  if (process.env.PUBLIC_ORIGIN) return origin === process.env.PUBLIC_ORIGIN;
  return ['https://', 'http://'].some((s) => origin === s + req.headers.host);
}
function configure(app) {
  app.set('trust proxy', 'loopback');
  app.use('/api', (req, res, next) => {
    if (!allowed(req)) return res.status(403).json({ error: 'invalid_origin' });
    next();
  });
}
module.exports = { allowed, configure };
