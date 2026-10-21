const mongoose = require("mongoose");

//lucky wheel spins per user per day (IST); limits free spins
const gameSpinSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    day: { type: String, required: true }, //YYYY-MM-DD
    spins: { type: Number, default: 0 },
    coinsWon: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

gameSpinSchema.index({ userId: 1, day: 1 }, { unique: true });

module.exports = mongoose.model("GameSpin", gameSpinSchema);
