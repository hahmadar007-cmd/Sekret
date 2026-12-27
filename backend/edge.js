const hosted = process.env.HOSTED === '1';
const origin = process.env.PUBLIC_ORIGIN;
function allowed(req, upgrade = false) {
  if (!hosted && !origin) return true;
  const host = req.headers.host;
  if (!host || !/^[a-z0-9.-]+(?::\d+)?$/i.test(host)) return false;
  const expected = origin || 'https://' + host;
  return (
    expected === 'https://' + host &&
    req.headers['x-forwarded-proto']?.split(',')[0] === 'https' &&
    (req.headers.origin === expected || (!upgrade && !req.headers.origin))
  );
}
function configure(app) {
  if (!hosted && !origin) return;
  app.set('trust proxy', hosted ? 1 : 'loopback');
  app.use((req, res, next) => {
    if (req.path === '/health') return next();
    if (!allowed(req)) return res.status(403).json({ error: 'invalid_origin' });
    res.set({
      'Strict-Transport-Security': 'max-age=2592000',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self' wss://" +
        req.headers.host +
        "; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'",
    });
    next();
  });
  if (hosted)
    app.use(
      require('express').static(__dirname + '/public', {
        index: 'index.html',
        setHeaders(res, path) {
          res.setHeader(
            'Cache-Control',
            path.includes('/assets/')
              ? 'public, max-age=31536000, immutable'
              : 'no-cache',
          );
        },
      }),
    );
}
module.exports = { allowed, configure, hosted };
