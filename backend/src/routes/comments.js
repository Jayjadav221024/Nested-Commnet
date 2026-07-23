const express = require('express');
const {
  listRootComments,
  listReplies,
  createComment,
  editComment,
  deleteComment,
  toggleLike,
  searchComments,
} = require('../controllers/commentController');
const { attachUser, requireAuth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');

const router = express.Router();
const postLimiter = rateLimit({ windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 3000 });

// Reads: public (attachUser still runs so req.user is available if a token IS sent)
router.get('/', attachUser, listRootComments);
router.get('/search', attachUser, searchComments);
router.get('/:rootId/replies', attachUser, listReplies);

// Writes: require auth. POST is additionally rate-limited per user.
router.post('/', attachUser, requireAuth, postLimiter, createComment);
router.patch('/:id', attachUser, requireAuth, editComment);
router.delete('/:id', attachUser, requireAuth, deleteComment);
router.post('/:id/like', attachUser, requireAuth, toggleLike);

module.exports = router;
