require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB } = require('../config/db');
const User = require('../models/User');
const { Comment, nextEventId } = require('../models/Comment');

async function seed() {
  await connectDB(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/nested_comments');
  await Promise.all([User.deleteMany({}), Comment.deleteMany({})]);

  const alice = new User({ username: 'alice' });
  await alice.setPassword('password123');
  await alice.save();

  const bob = new User({ username: 'bob' });
  await bob.setPassword('password123');
  await bob.save();

  const root = await Comment.create({
    parentId: null,
    author: { id: alice.id, username: alice.username },
    message: 'Welcome to the thread! Try replying, liking, and searching.',
    eventId: await nextEventId(),
    createdAt: new Date(Date.now() - 60000),
  });

  await Comment.create({
    parentId: root.id,
    author: { id: bob.id, username: bob.username },
    message: 'Nice, replies feel snappy!',
    eventId: await nextEventId(),
    createdAt: new Date(Date.now() - 30000),
  });

  console.log('Seeded users: alice/password123, bob/password123');
  await mongoose.disconnect();
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
