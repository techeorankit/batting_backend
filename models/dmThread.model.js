const mongoose = require("mongoose");

//inbox row of a user-to-user chat: last message and unread counts of both people
const dmThreadSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    users: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    lastText: { type: String, default: "" },
    lastSenderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    lastAt: { type: Date, default: Date.now },
    unread: { type: Map, of: Number, default: {} }, //userId -> messages not read yet
  },
  { timestamps: true, versionKey: false },
);

dmThreadSchema.index({ users: 1, lastAt: -1 });

module.exports = mongoose.model("DmThread", dmThreadSchema);
