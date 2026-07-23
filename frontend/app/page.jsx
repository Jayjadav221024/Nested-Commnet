'use client';
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '../components/AuthProvider';
import { useToast } from '../components/ToastProvider';
import { CommentsContext } from '../components/CommentsContext';
import { CommentTree } from '../components/CommentTree';
import { CommentForm } from '../components/CommentForm';
import { SearchBar } from '../components/SearchBar';
import { createCommentStore } from '../lib/commentStore';
import { useWebSocket } from '../lib/useWebSocket';
import { api, ApiError } from '../lib/api';

export default function HomePage() {
  const { user, ready, logout } = useAuth();
  const { showToast } = useToast();
  const storeRef = useRef(null);
  if (!storeRef.current) storeRef.current = createCommentStore();
  const store = storeRef.current;

  const [wsStatus, setWsStatus] = useState('connecting');
  const [searchState, setSearchState] = useState({ matchIds: new Set(), expandIds: new Set(), query: '' });

  useWebSocket({
    onEvent: (event) => store.applyEvent(event),
    onResyncRequired: () => {
      showToast('Reconnected after a while — refreshing the thread.', 'info');
      api.listRoots().then((res) => store.hydrateRootPage(res.comments, res.nextCursor));
    },
    onStatusChange: setWsStatus,
  });

  const ctxValue = useMemo(() => ({ store, user, showToast, searchState }), [store, user, showToast, searchState]);

  async function handleNewComment(message) {
    if (!user) {
      showToast('Log in to comment.', 'error');
      return;
    }
    const tempId = `temp-${Math.random().toString(36).slice(2)}`;
    store.addOptimistic({
      id: tempId,
      parentId: null,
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
    try {
      const { comment: real } = await api.createComment(null, message);
      store.replaceOptimistic(tempId, real);
    } catch (err) {
      store.rollbackOptimistic(tempId);
      showToast(err instanceof ApiError ? err.message : 'Failed to post comment.', 'error');
    }
  }

  return (
    <CommentsContext.Provider value={ctxValue}>
      <div className="page">
        <div className="page-header">
          <div>
            <span className="eyebrow">nested-comments-system</span>
            <h1>Discussion Thread</h1>
          </div>
          <div className="session">
            <span className={`ws-dot ws-dot--${wsStatus}`} title={`WebSocket: ${wsStatus}`} />
            {ready && user ? (
              <>
                <span className="user-chip">@{user.username}</span>
                <button className="btn btn--ghost" onClick={logout}>Log out</button>
              </>
            ) : ready ? (
              <>
                <Link className="btn btn--ghost" href="/login">Log in</Link>
                <Link className="btn btn--primary" href="/register">Sign up</Link>
              </>
            ) : null}
          </div>
        </div>

        <SearchBar onResults={setSearchState} />

        {user ? (
          <CommentForm onSubmit={handleNewComment} placeholder="Start a new comment…" />
        ) : (
          <p style={{ color: 'var(--text-dim)', fontSize: 13, marginBottom: 16 }}>
            Reading is open to everyone. <Link href="/login">Log in</Link> to comment, reply, or like.
          </p>
        )}

        <CommentTree />
      </div>
    </CommentsContext.Provider>
  );
}
