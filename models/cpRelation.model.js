const mongoose = require("mongoose");

//couple (CP) relationship between two users; points grow from gifts they send each other in voice rooms
const cpRelationSchema = new mongoose.Schema(
  {
    inviterId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    inviteeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: ["pending", "active", "rejected", "ended", "cancelled"], default: "pending" },
    points: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

cpRelationSchema.index({ inviterId: 1, status: 1 });
cpRelationSchema.index({ inviteeId: 1, status: 1 });
cpRelationSchema.index({ status: 1, points: -1 });

module.exports = mongoose.model("CpRelation", cpRelationSchema);
