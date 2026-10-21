const mongoose = require("mongoose");

//user-to-user follow (the older FollowerFollowing collection is user -> host and stays unchanged)
const userFollowSchema = new mongoose.Schema(
  {
    followerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    followingId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true, versionKey: false },
);

userFollowSchema.index({ followerId: 1, followingId: 1 }, { unique: true });
userFollowSchema.index({ followingId: 1 });

module.exports = mongoose.model("UserFollow", userFollowSchema);
