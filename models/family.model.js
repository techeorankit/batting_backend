const mongoose = require("mongoose");

const familySchema = new mongoose.Schema(
  {
    familyId: { type: String, unique: true }, //public numeric id
    name: { type: String, trim: true, required: true },
    image: { type: String, default: "" },
    announcement: { type: String, trim: true, default: "" },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    memberCount: { type: Number, default: 1 },
    maxMembers: { type: Number, default: 20 },
    contribution: { type: Number, default: 0 }, //coins members gifted in voice rooms (family ranking)
    isDisbanded: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);

familySchema.index({ isDisbanded: 1, memberCount: -1 });
familySchema.index({ isDisbanded: 1, createdAt: -1 });
familySchema.index({ isDisbanded: 1, contribution: -1 });

module.exports = mongoose.model("Family", familySchema);
