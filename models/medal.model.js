const mongoose = require("mongoose");

const { MEDAL_CATEGORIES, MEDAL_METRICS } = require("../types/constant");

//medal catalogue; metric + threshold medals unlock automatically from real counters, "manual" ones are awarded by admins
const medalSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, required: true },
    description: { type: String, trim: true, default: "" },
    category: { type: String, enum: MEDAL_CATEGORIES, default: "mission" },
    image: { type: String, default: "" },
    metric: { type: String, enum: MEDAL_METRICS, default: "manual" },
    threshold: { type: Number, min: 0, default: 0 },
    validDays: { type: Number, min: 0, default: 0 }, //0 = permanent once earned
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

medalSchema.index({ isActive: 1, category: 1, sort: 1 });

module.exports = mongoose.model("Medal", medalSchema);
