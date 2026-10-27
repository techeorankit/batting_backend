const mongoose = require("mongoose");

//Host timing: minutes a user sat on a mic seat in a party room, per day (India time). Counted every minute.
const hostTimeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    day: { type: String, required: true }, //YYYY-MM-DD (IST)
    minutes: { type: Number, default: 0 },
    lastMinute: { type: String, default: "" }, //last counted minute (UTC "YYYY-MM-DDTHH:mm"), stops double counting
    lastRoomId: { type: mongoose.Schema.Types.ObjectId, ref: "VoiceRoom", default: null },
  },
  { timestamps: true, versionKey: false },
);

hostTimeSchema.index({ userId: 1, day: 1 }, { unique: true });
hostTimeSchema.index({ day: 1, minutes: -1 });

module.exports = mongoose.model("HostTime", hostTimeSchema);
