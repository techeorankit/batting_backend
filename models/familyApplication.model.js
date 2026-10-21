const mongoose = require("mongoose");

const familyApplicationSchema = new mongoose.Schema(
  {
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: ["pending", "accepted", "rejected"], default: "pending" },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

familyApplicationSchema.index({ familyId: 1, status: 1, createdAt: -1 });
familyApplicationSchema.index({ familyId: 1, userId: 1, status: 1 });

module.exports = mongoose.model("FamilyApplication", familyApplicationSchema);
