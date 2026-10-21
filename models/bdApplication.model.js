const mongoose = require("mongoose");

//request from a user to become a BD (business developer); approved in the admin panel
const bdApplicationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    contact: { type: String, trim: true, default: "" },
    message: { type: String, trim: true, default: "" },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

bdApplicationSchema.index({ status: 1, createdAt: -1 });
bdApplicationSchema.index({ userId: 1, status: 1 });

module.exports = mongoose.model("BdApplication", bdApplicationSchema);
