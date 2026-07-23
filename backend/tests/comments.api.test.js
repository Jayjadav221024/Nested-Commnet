process.env.JWT_SECRET = 'test-secret';
process.env.RATE_LIMIT_WINDOW_MS = '3000';

const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');

let mongod;
let app;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = createApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(async () => {
  const collections = mongoose.connection.collections;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
});

async function registerUser(username = 'alice') {
  const res = await request(app).post('/api/auth/register').send({ username, password: 'password123' });
  return res.body.token;
}

describe('Auth-protected write routes', () => {
  test('POST /api/comments without a token is rejected with 401', async () => {
    const res = await request(app).post('/api/comments').send({ parentId: null, message: 'hello' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  test('POST /api/comments with a valid token succeeds and returns the created comment', async () => {
    const token = await registerUser('bob');
    const res = await request(app)
      .post('/api/comments')
      .set('Authorization', `Bearer ${token}`)
      .send({ parentId: null, message: 'first comment' });

    expect(res.status).toBe(201);
    expect(res.body.comment.message).toBe('first comment');
    expect(res.body.comment.author.username).toBe('bob');
    expect(res.body.comment.eventId).toBeGreaterThan(0);
  });

  test('DELETE on another user\'s comment is forbidden (403)', async () => {
    const tokenA = await registerUser('carol');
    const tokenB = await registerUser('dave');

    const created = await request(app)
      .post('/api/comments')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ parentId: null, message: 'carol says hi' });

    const res = await request(app)
      .delete(`/api/comments/${created.body.comment.id}`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('Rate limiting', () => {
  test('POST /comments is limited to 1 request per 3s per user', async () => {
    const token = await registerUser('erin');

    const first = await request(app)
      .post('/api/comments')
      .set('Authorization', `Bearer ${token}`)
      .send({ parentId: null, message: 'one' });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post('/api/comments')
      .set('Authorization', `Bearer ${token}`)
      .send({ parentId: null, message: 'two, immediately after' });

    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe('RATE_LIMITED');
    expect(second.headers['retry-after']).toBeDefined();
  });
});

describe('Cursor pagination', () => {
  test('GET /api/comments paginates root comments with a cursor, newest first, no duplicates across pages', async () => {
    const token = await registerUser('frank');

    // Create 5 root comments sequentially (rate limiter would block rapid
    // posts from the same user, so we bypass it here by writing directly).
    const { Comment, nextEventId } = require('../src/models/Comment');
    for (let i = 0; i < 5; i++) {
      const eventId = await nextEventId();
      // eslint-disable-next-line no-await-in-loop
      await Comment.create({
        parentId: null,
        author: { id: 'frank-id', username: 'frank' },
        message: `root ${i}`,
        eventId,
        createdAt: new Date(Date.now() + i * 1000),
      });
    }

    const page1 = await request(app).get('/api/comments').query({ limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body.comments).toHaveLength(2);
    expect(page1.body.comments[0].message).toBe('root 4'); // newest first
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await request(app).get('/api/comments').query({ limit: 2, cursor: page1.body.nextCursor });
    expect(page2.status).toBe(200);
    expect(page2.body.comments).toHaveLength(2);

    const idsPage1 = page1.body.comments.map((c) => c.id);
    const idsPage2 = page2.body.comments.map((c) => c.id);
    const overlap = idsPage1.filter((id) => idsPage2.includes(id));
    expect(overlap).toHaveLength(0); // no duplicates across pages

    expect(token).toBeTruthy();
  });
});

describe('Like toggling', () => {
  test('liking twice in a row toggles to unliked, and likedBy stays consistent with likes count', async () => {
    const token = await registerUser('grace');
    const created = await request(app)
      .post('/api/comments')
      .set('Authorization', `Bearer ${token}`)
      .send({ parentId: null, message: 'like me' });

    const id = created.body.comment.id;

    const likeRes = await request(app).post(`/api/comments/${id}/like`).set('Authorization', `Bearer ${token}`);
    expect(likeRes.status).toBe(200);
    expect(likeRes.body.liked).toBe(true);
    expect(likeRes.body.comment.likes).toBe(1);

    const unlikeRes = await request(app).post(`/api/comments/${id}/like`).set('Authorization', `Bearer ${token}`);
    expect(unlikeRes.status).toBe(200);
    expect(unlikeRes.body.liked).toBe(false);
    expect(unlikeRes.body.comment.likes).toBe(0);
  });
});
