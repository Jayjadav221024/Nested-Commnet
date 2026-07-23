const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth');
const commentRoutes = require('./routes/comments');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();

  app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));
  app.use(express.json({ limit: '256kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes);
  app.use('/api/comments', commentRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler); // must be registered last: global error-handling middleware

  return app;
}

module.exports = { createApp };
