const mongoose = require("mongoose");

const placeSchema = new mongoose.Schema(
  { rank: Number, userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, score: Number },
  { _id: false },
);

//one Weekly Star week (Monday 00:00 IST): its two star gifts, and once the week is over the final lists
const starWeekResultSchema = new mongoose.Schema(
  {
    weekStart: { type: Date, required: true, unique: true },
    weekEnd: { type: Date, required: true },
    giftIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Gift" }],
    giving: { type: [placeSchema], default: [] }, //supporters (sent star gifts)
    receiving: { type: [placeSchema], default: [] }, //charm (received star gifts)
    settledAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

module.exports = mongoose.model("StarWeekResult", starWeekResultSchema);
