const mongoose = require("mongoose");

//Agency (family) levels, set in the admin panel: a family reaches a level with its EXP; the level sets the member cap
const familyLevelSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, required: true }, //e.g. "C", "B", "A", "S"
    exp: { type: Number, min: 0, required: true }, //EXP needed to reach it (the first level is 0)
    maxMembers: { type: Number, min: 2, max: 1000, default: 20 },
    badge: { type: String, default: "" }, //badge picture; the app draws a shield with the name when empty
    color: { type: String, trim: true, default: "#b5651d" }, //shield colour when there is no picture
  },
  { timestamps: true, versionKey: false },
);

familyLevelSchema.index({ exp: 1 }, { unique: true });

module.exports = mongoose.model("FamilyLevel", familyLevelSchema);
