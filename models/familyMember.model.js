const mongoose = require("mongoose");

const familyMemberSchema = new mongoose.Schema(
  {
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["owner", "admin", "member"], default: "member" },
  },
  { timestamps: true, versionKey: false },
);

familyMemberSchema.index({ userId: 1 }, { unique: true }); //a user belongs to one family at a time
familyMemberSchema.index({ familyId: 1, role: 1 });

module.exports = mongoose.model("FamilyMember", familyMemberSchema);
