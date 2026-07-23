const jwt = require('jsonwebtoken');

// Attaches req.user if a valid Bearer token is present. Does NOT reject
// requests without a token — reads are public. Routes that require write
// access use `requireAuth` below on top of this.
function attachUser(req, _res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme === 'Bearer' && token) {
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      req.user = { id: payload.sub, username: payload.username };
    } catch (_err) {
      // invalid/expired token -> treat as unauthenticated, don't throw here
      req.user = null;
    }
  } else {
    req.user = null;
  }
  next();
}

// Hard-requires a valid, authenticated user. Used on every write route:
// create, reply, edit, delete, like.
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'A valid Bearer token is required for this action.' } });
  }
  next();
}

module.exports = { attachUser, requireAuth };
