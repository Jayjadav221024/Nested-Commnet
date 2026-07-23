const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { ApiError, asyncHandler } = require('../middleware/errorHandler');

function signToken(user) {
  return jwt.sign({ sub: user.id, username: user.username }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

const register = asyncHandler(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || username.trim().length < 3) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Username must be at least 3 characters.');
  }
  if (typeof password !== 'string' || password.length < 6) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Password must be at least 6 characters.');
  }

  const existing = await User.findOne({ username: username.trim() });
  if (existing) throw new ApiError(409, 'USERNAME_TAKEN', 'That username is already in use.');

  const user = new User({ username: username.trim() });
  await user.setPassword(password);
  await user.save();

  const token = signToken(user);
  res.status(201).json({ token, user: user.toPublic() });
});

const login = asyncHandler(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Username and password are required.');
  }

  const user = await User.findOne({ username: username.trim() });
  if (!user) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');

  const ok = await user.checkPassword(password);
  if (!ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.');

  const token = signToken(user);
  res.status(200).json({ token, user: user.toPublic() });
});

// Used by the frontend on refresh to re-validate a persisted token and
// re-hydrate the "current user" without asking them to log in again.
const me = asyncHandler(async (req, res) => {
  if (!req.user) throw new ApiError(401, 'UNAUTHENTICATED', 'No valid session.');
  res.json({ user: req.user });
});

module.exports = { register, login, me };
