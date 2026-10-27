const mongoose = require("mongoose");

//Anchor operation record: every change of guild (agency / family) membership, from the app or the admin panel
const GUILD_LOG_TYPES = ["create", "join", "add", "leave", "kick", "remove", "role", "transfer", "disband"];

const guildLogSchema = new mongoose.Schema(
  {
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", required: true },
    guildCode: { type: String, default: "" }, //Family.familyId at the time
    guildName: { type: String, default: "" },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }, //the anchor (member) it is about
    userUniqueId: { type: String, default: "" },
    userName: { type: String, default: "" },
    type: { type: String, enum: GUILD_LOG_TYPES, required: true },
    detail: { type: String, default: "" }, //e.g. "member → admin"
    operatorType: { type: String, enum: ["user", "admin", "subadmin", "system"], default: "user" },
    operatorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    operatorName: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

guildLogSchema.index({ createdAt: -1 });
guildLogSchema.index({ userUniqueId: 1, createdAt: -1 });
guildLogSchema.index({ type: 1, createdAt: -1 });
guildLogSchema.index({ familyId: 1, createdAt: -1 });

module.exports = mongoose.model("GuildLog", guildLogSchema);
module.exports.GUILD_LOG_TYPES = GUILD_LOG_TYPES;
