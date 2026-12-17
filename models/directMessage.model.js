const mongoose = require("mongoose");

//one message of a user-to-user chat ("key" = the two user ids sorted and joined)
const directMessageSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    receiverId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    text: { type: String, trim: true, default: "" },
    image: { type: String, default: "" }, //photo (path of an uploaded picture); a message has text, a photo or both
    clientId: { type: String, default: "" }, //sender's id for the message: a resend is not stored twice
    readAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

directMessageSchema.index({ key: 1, createdAt: -1 });
directMessageSchema.index({ senderId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $gt: "" } } });

module.exports = mongoose.model("DirectMessage", directMessageSchema);
