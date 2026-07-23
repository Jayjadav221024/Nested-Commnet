const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// A single global, monotonically-increasing counter for eventId, used for
// WebSocket missed-event recovery on reconnect. Stored in its own tiny
// collection so it survives restarts and works across multiple server
// instances (findByIdAndUpdate with $inc is atomic).
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.model('Counter', counterSchema);

async function nextEventId() {
  const doc = await Counter.findByIdAndUpdate(
    'eventId',
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  return doc.seq;
}

const commentSchema = new mongoose.Schema(
  {
    id: { type: String, default: uuidv4, unique: true, index: true },
    parentId: { type: String, default: null, index: true },
    author: {
      id: { type: String, required: true },
      username: { type: String, required: true },
    },
    message: { type: String, required: true, maxlength: 4000 },
    likes: { type: Number, default: 0 },
    likedBy: { type: [String], default: [] },
    isDeleted: { type: Boolean, default: false },
    editedAt: { type: Date, default: null },
    eventId: { type: Number, index: true },
    createdAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: false }
);

commentSchema.index({ parentId: 1, createdAt: -1 });

commentSchema.methods.toJSON = function toJSON() {
  return {
    id: this.id,
    parentId: this.parentId,
    author: this.author,
    message: this.isDeleted ? null : this.message,
    likes: this.likes,
    likedBy: this.likedBy,
    isDeleted: this.isDeleted,
    createdAt: this.createdAt.toISOString(),
    editedAt: this.editedAt ? this.editedAt.toISOString() : null,
    eventId: this.eventId,
  };
};

const CommentModel = mongoose.model('Comment', commentSchema);

module.exports = { Comment: CommentModel, nextEventId };
