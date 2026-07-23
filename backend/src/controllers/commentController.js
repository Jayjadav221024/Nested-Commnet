const { Comment, nextEventId } = require('../models/Comment');
const { ApiError, asyncHandler } = require('../middleware/errorHandler');
const { publish } = require('../ws/eventBus');

const EDIT_WINDOW_MS = (Number(process.env.EDIT_WINDOW_MINUTES) || 5) * 60 * 1000;

// ---- cursor helpers ---------------------------------------------------
// Opaque cursor = base64("<createdAtISO>_<id>"). We never use offset/limit:
// the cursor points at the last seen (createdAt, id) pair, which is stable
// even as new roots are inserted above it in real time.
function encodeCursor(comment) {
  return Buffer.from(`${comment.createdAt.toISOString()}_${comment.id}`).toString('base64');
}
function decodeCursor(cursor) {
  const decoded = Buffer.from(cursor, 'base64').toString('utf8');
  const idx = decoded.lastIndexOf('_');
  return { createdAt: new Date(decoded.slice(0, idx)), id: decoded.slice(idx + 1) };
}

// GET /api/comments?cursor=&limit=20  -> paginated ROOT comments only
const listRootComments = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  const query = { parentId: null };

  if (req.query.cursor) {
    const { createdAt, id } = decodeCursor(req.query.cursor);
    // strictly older than the cursor row, tie-broken by id for equal timestamps
    query.$or = [{ createdAt: { $lt: createdAt } }, { createdAt, id: { $lt: id } }];
  }

  const docs = await Comment.find(query).sort({ createdAt: -1, id: -1 }).limit(limit + 1).lean(false);
  const hasMore = docs.length > limit;
  const page = docs.slice(0, limit);

  res.json({
    comments: page.map((d) => d.toJSON()),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
  });
});

// GET /api/comments/:rootId/replies -> ALL descendants of a root, flat.
// The client runs the same O(n) tree-builder over this flat list, so the
// server never has to reason about nesting depth either.
const listReplies = asyncHandler(async (req, res) => {
  const { rootId } = req.params;
  const root = await Comment.findOne({ id: rootId });
  if (!root) throw new ApiError(404, 'NOT_FOUND', 'Comment not found.');

  // BFS over parentId links. For typical thread sizes this is a handful of
  // queries; documented trade-off in README vs. a materialized path / nested
  // set model which would fetch a whole subtree in one query at the cost of
  // more complex writes.
  const all = [];
  let frontier = [rootId];
  while (frontier.length) {
    const children = await Comment.find({ parentId: { $in: frontier } });
    if (!children.length) break;
    all.push(...children);
    frontier = children.map((c) => c.id);
  }

  res.json({ comments: all.map((d) => d.toJSON()) });
});

// POST /api/comments  { parentId: string|null, message: string }
const createComment = asyncHandler(async (req, res) => {
  const { parentId = null, message } = req.body || {};

  if (typeof message !== 'string' || !message.trim()) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message is required.');
  }
  if (message.length > 4000) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message is too long (max 4000 characters).');
  }
  if (parentId !== null) {
    const parent = await Comment.findOne({ id: parentId });
    if (!parent) throw new ApiError(400, 'VALIDATION_ERROR', 'Parent comment does not exist.');
  }

  const eventId = await nextEventId();
  const comment = await Comment.create({
    parentId,
    author: { id: req.user.id, username: req.user.username },
    message: message.trim(),
    eventId,
    createdAt: new Date(),
  });

  const json = comment.toJSON();
  publish({ eventId, type: 'comment_created', payload: json });
  res.status(201).json({ comment: json });
});

// PATCH /api/comments/:id  { message }
const editComment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { message } = req.body || {};
  if (typeof message !== 'string' || !message.trim()) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message is required.');
  }

  const comment = await Comment.findOne({ id });
  if (!comment || comment.isDeleted) throw new ApiError(404, 'NOT_FOUND', 'Comment not found.');
  if (comment.author.id !== req.user.id) {
    throw new ApiError(403, 'FORBIDDEN', 'You can only edit your own comments.');
  }
  if (Date.now() - comment.createdAt.getTime() > EDIT_WINDOW_MS) {
    throw new ApiError(403, 'EDIT_WINDOW_EXPIRED', 'The 5-minute edit window has passed.');
  }

  comment.message = message.trim();
  comment.editedAt = new Date();
  const eventId = await nextEventId();
  comment.eventId = eventId;
  await comment.save();

  const json = comment.toJSON();
  publish({ eventId, type: 'comment_edited', payload: json });
  res.json({ comment: json });
});

// DELETE /api/comments/:id  (soft delete / tombstone)
const deleteComment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const comment = await Comment.findOne({ id });
  if (!comment || comment.isDeleted) throw new ApiError(404, 'NOT_FOUND', 'Comment not found.');
  if (comment.author.id !== req.user.id) {
    throw new ApiError(403, 'FORBIDDEN', 'You can only delete your own comments.');
  }

  comment.isDeleted = true;
  comment.message = '';
  const eventId = await nextEventId();
  comment.eventId = eventId;
  await comment.save();

  const hasChildren = (await Comment.countDocuments({ parentId: id })) > 0;
  const json = comment.toJSON();
  // The client uses `hasChildren` to decide tombstone-in-place vs. full
  // removal, mirroring the server-side pruneEmptyDeletedLeaves logic.
  publish({ eventId, type: 'comment_deleted', payload: { ...json, hasChildren } });
  res.json({ comment: json, hasChildren });
});

// POST /api/comments/:id/like  (toggles like/unlike for the current user)
const toggleLike = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const userId = req.user.id;

  // Atomic, race-free toggle: try to add the like only if not already
  // present; if that matched nothing, try to remove it. Using
  // findOneAndUpdate with the like state IN the filter means two
  // simultaneous requests from the same user can't both succeed for the
  // same direction (the second one simply matches 0 documents).
  let updated = await Comment.findOneAndUpdate(
    { id, likedBy: { $ne: userId } },
    { $addToSet: { likedBy: userId }, $inc: { likes: 1 } },
    { new: true }
  );
  let liked = true;

  if (!updated) {
    updated = await Comment.findOneAndUpdate(
      { id, likedBy: userId },
      { $pull: { likedBy: userId }, $inc: { likes: -1 } },
      { new: true }
    );
    liked = false;
  }

  if (!updated) throw new ApiError(404, 'NOT_FOUND', 'Comment not found.');

  const eventId = await nextEventId();
  updated.eventId = eventId;
  await updated.save();

  const json = updated.toJSON();
  publish({ eventId, type: 'comment_liked', payload: json });
  res.json({ comment: json, liked });
});

// GET /api/comments/search?q=...
// Returns matching comments PLUS the id of every ancestor of each match, so
// the client can auto-expand the collapsed branches leading to a hit.
const searchComments = asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ matches: [], expandIds: [] });

  const regex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const matches = await Comment.find({ isDeleted: false, message: regex }).limit(100);

  // Walk parentId chains to collect every ancestor id that needs expanding.
  const expandIds = new Set();
  const parentCache = new Map();
  for (const m of matches) {
    let parentId = m.parentId;
    while (parentId) {
      expandIds.add(parentId);
      if (!parentCache.has(parentId)) {
        // eslint-disable-next-line no-await-in-loop
        const p = await Comment.findOne({ id: parentId }, 'parentId');
        parentCache.set(parentId, p ? p.parentId : null);
      }
      parentId = parentCache.get(parentId);
    }
  }

  res.json({
    matches: matches.map((m) => m.toJSON()),
    expandIds: Array.from(expandIds),
  });
});

module.exports = {
  listRootComments,
  listReplies,
  createComment,
  editComment,
  deleteComment,
  toggleLike,
  searchComments,
};
