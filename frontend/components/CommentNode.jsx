'use client';
import { memo, useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useCommentsContext } from './CommentsContext';
import { CommentForm } from './CommentForm';
import { highlightMatch } from './SearchBar';
import { api, ApiError } from '../lib/api';

const EDIT_WINDOW_MS = 5 * 60 * 1000;
const AUTO_COLLAPSE_DEPTH = 3;
const LIKE_DEBOUNCE_MS = 300;

function timeAgo(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function CommentNodeImpl({ id, depth }) {
  const { store, user, showToast } = useCommentsContext();

  // Scoped subscriptions: THIS is what guarantees a WebSocket event for one
  // comment only re-renders that comment's node, not the whole tree.
const getCommentSnapshot = useCallback(() => store.getNode(id), [store, id]);

const comment = useSyncExternalStore(
  useCallback((cb) => store.subscribeNode(id, cb), [store, id]),
  getCommentSnapshot,
  getCommentSnapshot
);

const getChildrenSnapshot = useCallback(() => store.getChildren(id), [store, id]);

const childIds = useSyncExternalStore(
  useCallback((cb) => store.subscribeChildren(id, cb), [store, id]),
  getChildrenSnapshot,
  getChildrenSnapshot
);
  const searchState = useCommentsContext().searchState;

  const forceExpand = searchState.expandIds.has(id) || searchState.matchIds.has(id);
  const [manualExpand, setManualExpand] = useState(null); // null = use default, else explicit override
  const collapsed = manualExpand !== null ? !manualExpand : depth >= AUTO_COLLAPSE_DEPTH && !forceExpand;

  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [liking, setLiking] = useState(false);
  const likeTimerRef = useRef(null);

  if (!comment) return null;

  const isAuthor = user && comment.author.id === user.id;
  const withinEditWindow = Date.now() - new Date(comment.createdAt).getTime() < EDIT_WINDOW_MS;
  const isTombstone = comment.isDeleted;
  const isOptimistic = comment.isOptimistic;

  const handleReply = useCallback(
    async (message) => {
      if (!user) {
        showToast('Log in to reply.', 'error');
        return;
      }
      const tempId = `temp-${Math.random().toString(36).slice(2)}`;
      store.addOptimistic({
        id: tempId,
        parentId: id,
        author: user,
        message,
        likes: 0,
        likedBy: [],
        isDeleted: false,
        createdAt: new Date().toISOString(),
        editedAt: null,
        eventId: -1,
        isOptimistic: true,
      });
      setReplying(false);
      try {
        const { comment: real } = await api.createComment(id, message);
        store.replaceOptimistic(tempId, real);
      } catch (err) {
        store.rollbackOptimistic(tempId);
        showToast(err instanceof ApiError ? err.message : 'Failed to post reply.', 'error');
      }
    },
    [id, store, user, showToast]
  );

  const handleEdit = useCallback(
    async (message) => {
      try {
        const { comment: updated } = await api.editComment(id, message);
        store.applyEvent({ type: 'comment_edited', payload: updated });
        setEditing(false);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Failed to save edit.', 'error');
      }
    },
    [id, store, showToast]
  );

  const handleDelete = useCallback(async () => {
    if (!window.confirm('Delete this comment?')) return;
    try {
      const { comment: deleted, hasChildren } = await api.deleteComment(id);
      store.applyEvent({ type: 'comment_deleted', payload: { ...deleted, hasChildren } });
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to delete comment.', 'error');
    }
  }, [id, store, showToast]);

  const handleLike = useCallback(() => {
    if (!user) {
      showToast('Log in to like comments.', 'error');
      return;
    }
    // Debounce rapid clicks (300ms) AND hard-disable the button while a
    // request is in flight, so a user can't fire two toggles that race
    // each other — the server's atomic findOneAndUpdate is the source of
    // truth, this is the client-side half of that guarantee.
    if (liking) return;
    clearTimeout(likeTimerRef.current);
    likeTimerRef.current = setTimeout(async () => {
      setLiking(true);
      try {
        const { comment: updated } = await api.likeComment(id);
        store.applyEvent({ type: 'comment_liked', payload: updated });
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Failed to update like.', 'error');
      } finally {
        setLiking(false);
      }
    }, LIKE_DEBOUNCE_MS);
  }, [id, store, user, showToast, liking]);

  const iLiked = user && comment.likedBy.includes(user.id);
  const messageNode = searchState.query && !isTombstone ? highlightMatch(comment.message, searchState.query) : comment.message;

  return (
    <div className={`c-node depth-${Math.min(depth, 8)} ${comment.orphan ? 'c-node--orphan' : ''}`}>
      <div className="c-rail" aria-hidden="true">
        <span className="c-rail__dot" />
        {childIds.length > 0 && !collapsed && <span className="c-rail__line" />}
      </div>

      <div className="c-body">
        <div className="c-meta">
          {childIds.length > 0 && (
            <button className="c-collapse-btn" onClick={() => setManualExpand(collapsed)} aria-label={collapsed ? 'Expand thread' : 'Collapse thread'}>
              {collapsed ? '▸' : '▾'}
            </button>
          )}
          <span className="c-author">{isTombstone ? '—' : comment.author.username}</span>
          {!isTombstone && <time className="c-time">{timeAgo(comment.createdAt)}</time>}
          {comment.editedAt && !isTombstone && <span className="c-edited">(edited)</span>}
          {isOptimistic && <span className="c-pending spinner" aria-label="Sending" />}
          <span className="c-event" title="Server event id (for reconnect recovery)">
            #{comment.eventId >= 0 ? comment.eventId : '…'}
          </span>
        </div>

        {editing ? (
          <CommentForm
            onSubmit={handleEdit}
            onCancel={() => setEditing(false)}
            placeholder="Edit your comment…"
            autoFocus
            submitLabel="Save"
          />
        ) : (
          <p className={`c-message ${isTombstone ? 'c-message--deleted' : ''}`}>
            {isTombstone ? '[deleted]' : messageNode}
          </p>
        )}

        {!isTombstone && (
          <div className="c-actions">
            <button className={`c-like ${iLiked ? 'c-like--active' : ''}`} onClick={handleLike} disabled={liking}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill={iLiked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                <path d="M12 21s-6.7-4.35-9.3-8.2C.8 9.7 1.7 6 5 5c2-.6 3.9.3 5 2 1.1-1.7 3-2.6 5-2 3.3 1 4.2 4.7 2.3 7.8C18.7 16.65 12 21 12 21z" />
              </svg>
              {comment.likes}
            </button>
            <button className="c-action-btn" onClick={() => setReplying((v) => !v)}>
              Reply
            </button>
            {isAuthor && withinEditWindow && (
              <button className="c-action-btn" onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            {isAuthor && (
              <button className="c-action-btn c-action-btn--danger" onClick={handleDelete}>
                Delete
              </button>
            )}
          </div>
        )}

        {replying && (
          <CommentForm onSubmit={handleReply} onCancel={() => setReplying(false)} placeholder={`Reply to ${comment.author.username}…`} autoFocus />
        )}

        {childIds.length > 0 && !collapsed && (
          <div className="c-children">
            {childIds.map((childId) => (
              <CommentNode key={childId} id={childId} depth={depth + 1} />
            ))}
          </div>
        )}
        {childIds.length > 0 && collapsed && (
          <button className="c-show-replies" onClick={() => setManualExpand(true)}>
            Show {childIds.length} {childIds.length === 1 ? 'reply' : 'replies'}
          </button>
        )}
      </div>
    </div>
  );
}

// React.memo + the scoped useSyncExternalStore subscriptions above are what
// keep a like/edit/delete on one comment from re-rendering its siblings or
// ancestors: this component only re-renders when ITS OWN id's data or
// children array actually changes reference in the store.
export const CommentNode = memo(CommentNodeImpl);
