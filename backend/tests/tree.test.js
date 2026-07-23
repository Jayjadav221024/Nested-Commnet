const { buildCommentTree } = require('../src/lib/commentTree');

function makeComment(overrides) {
  return {
    id: overrides.id,
    parentId: overrides.parentId ?? null,
    author: { id: 'u1', username: 'alice' },
    message: overrides.message ?? `msg-${overrides.id}`,
    likes: 0,
    likedBy: [],
    isDeleted: overrides.isDeleted ?? false,
    createdAt: overrides.createdAt ?? new Date(overrides.t ?? 0).toISOString(),
    editedAt: null,
    eventId: overrides.eventId ?? 0,
  };
}

describe('buildCommentTree', () => {
  test('builds a simple parent -> child tree', () => {
    const flat = [
      makeComment({ id: 'a', parentId: null, t: 1 }),
      makeComment({ id: 'b', parentId: 'a', t: 2 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe('a');
    expect(tree[0].children).toHaveLength(1);
    expect(tree[0].children[0].id).toBe('b');
  });

  test('supports unlimited depth with no hardcoded levels', () => {
    const depth = 50;
    const flat = [];
    let parentId = null;
    for (let i = 0; i < depth; i++) {
      flat.push(makeComment({ id: `n${i}`, parentId, t: i }));
      parentId = `n${i}`;
    }
    const tree = buildCommentTree(flat);
    let node = tree[0];
    let count = 1;
    while (node.children.length) {
      node = node.children[0];
      count++;
    }
    expect(count).toBe(depth);
  });

  test('re-attaches an orphan comment that arrives before its parent, in a single pass', () => {
    // Child appears BEFORE its parent in the flat array — simulates
    // out-of-order arrival from the API / WebSocket.
    const flat = [
      makeComment({ id: 'child', parentId: 'parent', t: 2 }),
      makeComment({ id: 'parent', parentId: null, t: 1 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe('parent');
    expect(tree[0].children.map((c) => c.id)).toEqual(['child']);
  });

  test('resolves multi-level orphan chains (grandchild before child before parent)', () => {
    const flat = [
      makeComment({ id: 'grandchild', parentId: 'child', t: 3 }),
      makeComment({ id: 'child', parentId: 'parent', t: 2 }),
      makeComment({ id: 'parent', parentId: null, t: 1 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree).toHaveLength(1);
    expect(tree[0].children[0].id).toBe('child');
    expect(tree[0].children[0].children[0].id).toBe('grandchild');
  });

  test('surfaces true orphans (parent missing entirely from the batch) as flagged roots instead of dropping them', () => {
    const flat = [makeComment({ id: 'lost', parentId: 'never-arrived', t: 1 })];
    const tree = buildCommentTree(flat);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe('lost');
    expect(tree[0].orphan).toBe(true);
  });

  test('tombstones a soft-deleted comment WITH children: stays in tree, message blanked', () => {
    const flat = [
      makeComment({ id: 'a', parentId: null, isDeleted: true, message: 'gone', t: 1 }),
      makeComment({ id: 'b', parentId: 'a', t: 2 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe('a');
    expect(tree[0].isDeleted).toBe(true);
    expect(tree[0].message).toBeNull();
    expect(tree[0].children).toHaveLength(1);
  });

  test('prunes a soft-deleted LEAF comment (no children) entirely', () => {
    const flat = [
      makeComment({ id: 'a', parentId: null, t: 1 }),
      makeComment({ id: 'b', parentId: 'a', isDeleted: true, t: 2 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree[0].children).toHaveLength(0);
  });

  test('descendants of a tombstoned node keep their position after pruning', () => {
    const flat = [
      makeComment({ id: 'a', parentId: null, t: 1 }),
      makeComment({ id: 'b', parentId: 'a', isDeleted: true, t: 2 }),
      makeComment({ id: 'c', parentId: 'b', t: 3 }),
    ];
    const tree = buildCommentTree(flat);
    expect(tree[0].children).toHaveLength(1); // b survives (has a child)
    expect(tree[0].children[0].id).toBe('b');
    expect(tree[0].children[0].isDeleted).toBe(true);
    expect(tree[0].children[0].children[0].id).toBe('c'); // c still positioned under b
  });
});
