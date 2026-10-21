const mongoose = require("mongoose");

//presence of a user inside a voice room (one row per user per room)
const voiceRoomMemberSchema = new mongoose.Schema(
  {
    roomId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRoom", required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    agoraUid: { type: Number, required: true },
    socketId: { type: String, default: "" },
    joinedAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

voiceRoomMemberSchema.index({ roomId: 1, userId: 1 }, { unique: true });
voiceRoomMemberSchema.index({ userId: 1 });
voiceRoomMemberSchema.index({ socketId: 1 });

module.exports = mongoose.model("VoiceRoomMember", voiceRoomMemberSchema);
