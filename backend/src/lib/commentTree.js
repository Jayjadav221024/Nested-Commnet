/**
 * commentTree.js
 * ----------------------------------------------------------------------------
 * Builds a nested comment tree from a FLAT array of comment records in O(n)
 * time and O(n) space, using a HashMap (JS Map) rather than recursive lookups.
 *
 * Why a HashMap approach:
 *   - Naive tree construction (find children by filtering the array for each
 *     node) is O(n^2). A single pass that indexes every node by id, followed
 *     by a single pass that wires children onto parents, is O(n).
 *   - Depth is not hardcoded anywhere: a node just holds a `children` array,
 *     so the resulting tree can be arbitrarily deep. Rendering recurses (or
 *     iterates via a stack) over `children`, it never assumes a depth.
 *
 * Orphan handling (comments that arrive/exist before their parent):
 *   - While wiring, if a comment's parentId is not yet in the map OR is in
 *     the map but hasn't been visited as a "resolved" parent yet, we do NOT
 *     drop it. We push it onto an `orphanQueue` keyed by the missing
 *     parentId (Map<parentId, node[]>).
 *   - Because we build the FULL id -> node map first (pass 1), by the time
 *     we do the wiring pass (pass 2) every node that exists in the input
 *     array is already addressable. So "orphan" here really only means
 *     "parent record does not exist in this batch at all" (e.g. the parent
 *     hasn't loaded yet on the client, or was paginated separately).
 *   - A SECOND, single pass over the map re-attaches any queued children
 *     whose parent now exists (this covers multi-level orphan chains: a
 *     grandchild queued under a child that was itself queued gets resolved
 *     because we attach children objects by reference, so attaching a
 *     parent's own subtree happens once and carries its already-attached
 *     children with it).
 *   - Anything left in orphanQueue after that has NO known parent in this
 *     data set at all; we surface those as top-level roots so they are never
 *     silently dropped, and tag them `orphan: true` so the UI can visually
 *     flag them (this only matters for out-of-order arrival in a single
 *     WebSocket batch; the incremental client-side reconciler in
 *     frontend/lib/commentTree.js resolves these permanently once the real
 *     parent event arrives).
 *
 * Soft delete / tombstoning:
 *   - A soft-deleted comment with children must stay IN the tree so its
 *     descendants keep their position; we keep the node but the API/UI
 *     render it as "[deleted]" (see isDeleted flag, message is blanked here).
 *   - A soft-deleted comment with NO children is filtered out entirely
 *     (pruned) after the tree is built, since there's nothing depending on
 *     its position.
 */

function buildCommentTree(flatComments) {
  const nodeMap = new Map(); // id -> node (with children[])
  const orphanQueue = new Map(); // parentId -> node[]
  const roots = [];

  // Pass 1: index every node by id, normalize shape.
  for (const raw of flatComments) {
    nodeMap.set(raw.id, {
      ...raw,
      message: raw.isDeleted ? null : raw.message,
      children: [],
    });
  }

  // Pass 2: wire each node onto its parent, or queue it as an orphan.
  for (const node of nodeMap.values()) {
    if (node.parentId === null || node.parentId === undefined) {
      roots.push(node);
      continue;
    }
    const parent = nodeMap.get(node.parentId);
    if (parent) {
      parent.children.push(node);
    } else {
      if (!orphanQueue.has(node.parentId)) orphanQueue.set(node.parentId, []);
      orphanQueue.get(node.parentId).push(node);
    }
  }

  // Pass 3 (still O(n)): re-attach any orphans whose parent DID show up
  // in this batch. Iterating nodeMap once is enough because children are
  // objects held by reference — attaching a parent to its grandparent
  // automatically brings along any children it already resolved.
  for (const node of nodeMap.values()) {
    if (orphanQueue.has(node.id)) {
      node.children.push(...orphanQueue.get(node.id));
      orphanQueue.delete(node.id);
    }
  }

  // Whatever remains has no parent anywhere in this data set — surface as
  // root-level so nothing is silently lost, flagged for the UI.
  for (const [, nodes] of orphanQueue.entries()) {
    for (const n of nodes) {
      n.orphan = true;
      roots.push(n);
    }
  }

  pruneEmptyDeletedLeaves(roots);
  sortTreeNewestFirst(roots);
  return roots;
}

// Remove soft-deleted comments that have no children (nothing to preserve
// position for). Recurses through the tree in a single depth-first sweep.
function pruneEmptyDeletedLeaves(nodes) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.children.length) pruneEmptyDeletedLeaves(node.children);
    if (node.isDeleted && node.children.length === 0) {
      nodes.splice(i, 1);
    }
  }
}

function sortTreeNewestFirst(nodes) {
  nodes.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  for (const n of nodes) {
    if (n.children.length) sortTreeNewestFirst(n.children);
  }
}

module.exports = { buildCommentTree, pruneEmptyDeletedLeaves };
