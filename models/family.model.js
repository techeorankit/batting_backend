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
    exp: { type: Number, default: 0, min: 0 }, //level EXP: members' gift coins x the EXP rate, plus admin changes
    familyType: { type: String, enum: ["voice", "live"], default: "voice" }, //shown as Type: Voice / Live
    isDisbanded: { type: Boolean, default: false },
    //agency opened by a BD in the app (BD Center): the family is that agency's page in the app
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: "Agency", default: null },
    bdUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

familySchema.index({ isDisbanded: 1, memberCount: -1 });
familySchema.index({ isDisbanded: 1, createdAt: -1 });
familySchema.index({ isDisbanded: 1, contribution: -1 });
familySchema.index({ isDisbanded: 1, exp: -1 });

module.exports = mongoose.model("Family", familySchema);
