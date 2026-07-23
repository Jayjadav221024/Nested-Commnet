/**
 * commentStore.js
 * ----------------------------------------------------------------------------
 * A tiny normalized, mutable-under-the-hood store (id -> comment, id ->
 * ordered childIds) with a pub/sub layer built on the same primitives
 * React's `useSyncExternalStore` expects. This is what makes requirement
 * #10 possible: "a WebSocket event for comment #47 must not trigger
 * re-renders for unrelated comments." Each <CommentNode id="47"> subscribes
 * ONLY to store.subscribe(47, cb) — a like on comment #47 notifies exactly
 * that listener set, nothing else re-renders.
 *
 * It reuses the exact same O(n) HashMap + orphan-queue algorithm as the
 * backend (backend/src/lib/commentTree.js) for the initial hydration of a
 * flat comment list, and extends it with an INCREMENTAL version for
 * one-at-a-time WebSocket events, so a child that streams in before its
 * parent is queued and silently re-attached the moment the parent shows up
 * — without ever re-building the whole tree.
 */

function makeEmpty() {
  return {
    byId: new Map(), // id -> comment (flat fields only, no children array)
    childrenOf: new Map(), // parentId -> array of childIds, ordered newest-first
    orphanQueue: new Map(), // missing parentId -> array of childIds waiting on it
    rootIds: [], // ordered newest-first
    rootCursor: null,
    rootHasMore: true,
    hydratedReplies: new Set(), // rootIds whose full descendant subtree has been fetched
  };
}

export class CommentStore {
  constructor() {
    this.state = makeEmpty();
    this.nodeListeners = new Map(); // id -> Set<fn>
    this.rootListeners = new Set(); // fn() — notified when rootIds array changes
    this.childListeners = new Map(); // parentId -> Set<fn> — notified when that node's children array changes
  }

  // ---- subscriptions -----------------------------------------------------
  subscribeNode(id, cb) {
    if (!this.nodeListeners.has(id)) this.nodeListeners.set(id, new Set());
    this.nodeListeners.get(id).add(cb);
    return () => this.nodeListeners.get(id)?.delete(cb);
  }

  subscribeChildren(parentId, cb) {
    const key = parentId ?? '__root__';
    if (!this.childListeners.has(key)) this.childListeners.set(key, new Set());
    this.childListeners.get(key).add(cb);
    return () => this.childListeners.get(key)?.delete(cb);
  }

  subscribeRoots(cb) {
    this.rootListeners.add(cb);
    return () => this.rootListeners.delete(cb);
  }

  notifyNode(id) {
    this.nodeListeners.get(id)?.forEach((cb) => cb());
  }

  notifyChildren(parentId) {
    const key = parentId ?? '__root__';
    this.childListeners.get(key)?.forEach((cb) => cb());
  }

  // ---- reads ---------------------------------------------------------------
  getNode(id) {
    return this.state.byId.get(id) || null;
  }

  getChildren(parentId) {
    return this.state.childrenOf.get(parentId) || EMPTY_ARR;
  }

  getRootIds() {
    return this.state.rootIds;
  }

  hasHydratedReplies(rootId) {
    return this.state.hydratedReplies.has(rootId);
  }

  // ---- writes: hydration from REST -----------------------------------------
  // Merge a fresh page of root comments (cursor pagination). Newest-first;
  // appends after existing roots since pages move backward in time.
  hydrateRootPage(comments, nextCursor) {
    for (const c of comments) this._upsertRaw(c);
    const newIds = comments.map((c) => c.id).filter((id) => !this.state.rootIds.includes(id));
    this.state.rootIds.push(...newIds);
    this.state.rootCursor = nextCursor;
    this.state.rootHasMore = Boolean(nextCursor);
    this.rootListeners.forEach((cb) => cb());
  }

  // Merge a full flat descendant list for one root's thread, using the same
  // batch O(n) algorithm as the backend, then splice results into the store.
  hydrateReplies(rootId, flatDescendants) {
    for (const c of flatDescendants) this._upsertRaw(c);
    // Rebuild childrenOf links for exactly these nodes (batch pass, O(n) in
    // the size of this thread only — not the whole store).
    const ids = new Set(flatDescendants.map((c) => c.id));
    ids.add(rootId);
    for (const id of ids) {
      const node = this.state.byId.get(id);
      if (!node) continue;
      const parentId = node.parentId;
      if (parentId && ids.has(parentId)) {
        this._linkChild(parentId, id, { silent: true });
      }
    }
    this.state.hydratedReplies.add(rootId);
    this._notifySubtree(rootId);
  }

  // ---- writes: incremental (WebSocket) -------------------------------------
  applyEvent(event) {
    const { type, payload } = event;
    if (type === 'comment_created') this._applyCreated(payload);
    else if (type === 'comment_edited') this._applyUpdated(payload);
    else if (type === 'comment_liked') this._applyUpdated(payload);
    else if (type === 'comment_deleted') this._applyDeleted(payload);
  }

  _applyCreated(comment) {
    const existed = this.state.byId.has(comment.id);
    this._upsertRaw(comment);
    if (existed) return; // duplicate delivery (e.g. resume overlap) — ignore

    if (comment.parentId === null) {
      this.state.rootIds.unshift(comment.id); // new roots appear at the top, no scroll jump (handled by CSS/anchor in UI)
      this.rootListeners.forEach((cb) => cb());
    } else if (this.state.byId.has(comment.parentId) && this._parentIsLinked(comment.parentId)) {
      this._linkChild(comment.parentId, comment.id);
    } else {
      // Orphan: parent not seen yet (e.g. its thread hasn't been fetched,
      // or the create event for the parent hasn't arrived yet in this
      // client's session). Queue it; resolved the moment the parent links in.
      if (!this.state.orphanQueue.has(comment.parentId)) this.state.orphanQueue.set(comment.parentId, []);
      this.state.orphanQueue.get(comment.parentId).push(comment.id);
    }

    // This new node might itself be the missing parent for earlier orphans.
    this._resolveOrphansFor(comment.id);
  }

  _applyUpdated(comment) {
    if (!this.state.byId.has(comment.id)) return;
    this._upsertRaw(comment);
    this.notifyNode(comment.id); // scoped: only listeners for THIS id re-render
  }

  _applyDeleted(payload) {
    const { hasChildren, ...comment } = payload;
    if (!this.state.byId.has(comment.id)) return;
    this._upsertRaw(comment);

    if (!hasChildren) {
      // leaf tombstone -> remove entirely, mirrors server pruneEmptyDeletedLeaves
      const parentId = comment.parentId;
      this.state.byId.delete(comment.id);
      if (parentId === null) {
        this.state.rootIds = this.state.rootIds.filter((id) => id !== comment.id);
        this.rootListeners.forEach((cb) => cb());
      } else {
        const siblings = this.state.childrenOf.get(parentId) || [];
        this.state.childrenOf.set(parentId, siblings.filter((id) => id !== comment.id));
        this.notifyChildren(parentId);
      }
    } else {
      this.notifyNode(comment.id); // stays in tree, renders as [deleted]
    }
  }

  // ---- optimistic UI --------------------------------------------------------
  addOptimistic(tempComment) {
    this._applyCreated(tempComment);
  }

  replaceOptimistic(tempId, realComment) {
    const parentId = this.state.byId.get(tempId)?.parentId ?? null;
    this.state.byId.delete(tempId);
    if (parentId === null) {
      this.state.rootIds = this.state.rootIds.map((id) => (id === tempId ? realComment.id : id));
    } else {
      const siblings = this.state.childrenOf.get(parentId) || [];
      this.state.childrenOf.set(parentId, siblings.map((id) => (id === tempId ? realComment.id : id)));
    }
    this._upsertRaw(realComment);
    if (parentId === null) this.rootListeners.forEach((cb) => cb());
    else this.notifyChildren(parentId);
    this._resolveOrphansFor(realComment.id);
  }

  // Rollback ONLY removes the one optimistic node from its direct parent's
  // child list (or roots) — it never touches any other part of the tree,
  // satisfying "rollback must not affect any other part of the tree."
  rollbackOptimistic(tempId) {
    const node = this.state.byId.get(tempId);
    if (!node) return;
    const parentId = node.parentId;
    this.state.byId.delete(tempId);
    if (parentId === null) {
      this.state.rootIds = this.state.rootIds.filter((id) => id !== tempId);
      this.rootListeners.forEach((cb) => cb());
    } else {
      const siblings = this.state.childrenOf.get(parentId) || [];
      this.state.childrenOf.set(parentId, siblings.filter((id) => id !== tempId));
      this.notifyChildren(parentId);
    }
  }

  // ---- internals --------------------------------------------------------
  _upsertRaw(comment) {
    this.state.byId.set(comment.id, comment);
  }

  _parentIsLinked(parentId) {
    // A parent counts as "linked" if it's a root, or if it's already
    // somewhere in the childrenOf graph (i.e. reachable from a root).
    return this.state.rootIds.includes(parentId) || [...this.state.childrenOf.values()].some((arr) => arr.includes(parentId));
  }

  _linkChild(parentId, childId, { silent = false } = {}) {
    if (!this.state.childrenOf.has(parentId)) this.state.childrenOf.set(parentId, []);
    const arr = this.state.childrenOf.get(parentId);
    if (!arr.includes(childId)) arr.unshift(childId);
    if (!silent) this.notifyChildren(parentId);
  }

  // When a node with id `parentId` becomes available/linked, pull any
  // queued orphan children onto it, then recurse (a resolved child may
  // itself be the parent other orphans were waiting on).
  _resolveOrphansFor(parentId) {
    const waiting = this.state.orphanQueue.get(parentId);
    if (!waiting || !waiting.length) return;
    this.state.orphanQueue.delete(parentId);
    for (const childId of waiting) {
      this._linkChild(parentId, childId);
      this._resolveOrphansFor(childId);
    }
  }

  _notifySubtree(rootId) {
    this.notifyNode(rootId);
    this.notifyChildren(rootId);
    for (const childId of this.getChildren(rootId)) this._notifySubtree(childId);
  }
}

const EMPTY_ARR = [];

export function createCommentStore() {
  return new CommentStore();
}
