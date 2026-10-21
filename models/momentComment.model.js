const mongoose = require("mongoose");

const momentCommentSchema = new mongoose.Schema(
  {
    momentId: { type: mongoose.Schema.Types.ObjectId, ref: "Moment", required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    text: { type: String, trim: true, required: true },
    replyToUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

momentCommentSchema.index({ momentId: 1, createdAt: 1 });

module.exports = mongoose.model("MomentComment", momentCommentSchema);
