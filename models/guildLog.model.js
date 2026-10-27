const mongoose = require("mongoose");

//Anchor operation record: every change of a guild (agency / family) and its membership, from the app or the admin panel
//(Guild information, Guild members and the Agency page). Guild-level rows (edit, enable, ...) have no anchor.
const GUILD_LOG_TYPES = ["create", "join", "add", "leave", "kick", "remove", "role", "transfer", "disband", "edit", "enable", "disable", "delete"];

const guildLogSchema = new mongoose.Schema(
  {
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", default: null }, //null: an agency without guild page
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: "Agency", default: null },
    agencyCode: { type: String, default: "" },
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
guildLogSchema.index({ agencyId: 1, createdAt: -1 });

module.exports = mongoose.model("GuildLog", guildLogSchema);
module.exports.GUILD_LOG_TYPES = GUILD_LOG_TYPES;
