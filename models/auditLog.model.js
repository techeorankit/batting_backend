const mongoose = require("mongoose");

//append-only record of sensitive admin actions
const auditLogSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ["admin", "subadmin", "system"], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, default: null },
    actorEmail: { type: String, default: "" },
    action: { type: String, required: true }, //e.g. role.grant, role.revoke, voiceRoom.suspend
    targetType: { type: String, default: "" },
    targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    ip: { type: String, default: "" },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  },
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1 });
auditLogSchema.index({ action: 1 });

module.exports = mongoose.model("AuditLog", auditLogSchema);
