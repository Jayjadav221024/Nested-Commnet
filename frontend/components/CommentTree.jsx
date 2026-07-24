'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCommentsContext } from './CommentsContext';
import { CommentNode } from './CommentNode';
import { api } from '../lib/api';

const ESTIMATED_ROW_HEIGHT = 96;

// Lazily mounts its children only once scrolled near the viewport, and
// keeps a fixed-height placeholder otherwise. This is what keeps the page
// smooth with 500+ comments (requirement #10) without pulling in a
// virtualization/tree library — plain IntersectionObserver + a reserved
// height so the scrollbar doesn't jump as nodes mount/unmount.
function LazyMount({ children, estimatedHeight = ESTIMATED_ROW_HEIGHT }) {
  const ref = useRef(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visible) return undefined;
    const el = ref.current;
    if (!el) return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { rootMargin: '600px 0px' } // pre-mount slightly before it scrolls into view
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <div ref={ref} style={visible ? undefined : { minHeight: estimatedHeight }}>
      {visible ? children : null}
    </div>
  );
}

export function CommentTree() {
  const { store } = useCommentsContext();
const getRootSnapshot = useCallback(() => store.getRootIds(), [store]);

const rootIds = useSyncExternalStore(
  useCallback((cb) => store.subscribeRoots(cb), [store]),
  getRootSnapshot,
  getRootSnapshot
);
  const [loadingMore, setLoadingMore] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const cursorRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listRoots()
      .then((res) => {
        if (cancelled) return;
        store.hydrateRootPage(res.comments, res.nextCursor);
        cursorRef.current = res.nextCursor;
        setHasMore(Boolean(res.nextCursor));
      })
      .finally(() => !cancelled && setInitialLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMore = useCallback(async () => {
    if (!cursorRef.current || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api.listRoots(cursorRef.current);
      // De-duplication against comments already pushed via WebSocket:
      // hydrateRootPage only appends ids not already present in rootIds,
      // so a root that arrived live in the meantime is never double-added.
      store.hydrateRootPage(res.comments, res.nextCursor);
      cursorRef.current = res.nextCursor;
      setHasMore(Boolean(res.nextCursor));
    } finally {
      setLoadingMore(false);
    }
  }, [store, loadingMore]);

  if (initialLoading) {
    return (
      <div className="thread-skeleton" aria-busy="true">
        {[...Array(4)].map((_, i) => (
          <div className="skeleton-row" key={i} />
        ))}
      </div>
    );
  }

  if (rootIds.length === 0) {
    return <div className="empty-state">No comments yet — be the first to start the thread.</div>;
  }

  return (
    <div className="comment-tree">
      {rootIds.map((id) => (
        <LazyMount key={id}>
          <RootThread id={id} />
        </LazyMount>
      ))}
      {hasMore && (
        <button className="btn btn--ghost load-more" onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? <span className="spinner" /> : 'Load more comments'}
        </button>
      )}
    </div>
  );
}

// Fetches the full reply subtree for one root the first time it mounts
// (lazily, per LazyMount above), then hands off to CommentNode which reads
// straight from the store from then on.
function RootThread({ id }) {
  const { store } = useCommentsContext();
  useEffect(() => {
    if (!store.hasHydratedReplies(id)) {
      api.listReplies(id).then((res) => store.hydrateReplies(id, res.comments));
    }
  }, [id, store]);

  return <CommentNode id={id} depth={0} />;
}
