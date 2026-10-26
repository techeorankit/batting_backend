const mongoose = require("mongoose");

//admin ban record: an account, a device (the app's device ID, User.identity) or an IP address
const banSchema = new mongoose.Schema(
  {
    banId: { type: Number, required: true, unique: true }, //short number shown in the panel
    type: { type: String, enum: ["account", "device", "ip"], required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    uniqueId: { type: String, trim: true, default: "" }, //Dream ID at the time of the ban
    deviceId: { type: String, trim: true, default: "" },
    ip: { type: String, trim: true, default: "" },
    reason: { type: String, trim: true, default: "" },
    startAt: { type: Date, default: Date.now },
    endAt: { type: Date, default: null }, //null = permanent
    //active until endAt passes ("ended") or an admin lifts it ("unlocked")
    status: { type: String, enum: ["active", "ended", "unlocked"], default: "active" },
    unlockedAt: { type: Date, default: null },
    unlockNote: { type: String, trim: true, default: "" },
    createdBy: { type: { type: String, default: "admin" }, id: { type: mongoose.Schema.Types.ObjectId, default: null }, email: { type: String, default: "" } },
    unlockedBy: { type: { type: String, default: "" }, id: { type: mongoose.Schema.Types.ObjectId, default: null }, email: { type: String, default: "" } },
  },
  { timestamps: true, versionKey: false },
);

banSchema.index({ status: 1, type: 1, endAt: 1 });
banSchema.index({ userId: 1, status: 1 });
banSchema.index({ deviceId: 1, status: 1 }, { partialFilterExpression: { deviceId: { $gt: "" } } });
banSchema.index({ ip: 1, status: 1 }, { partialFilterExpression: { ip: { $gt: "" } } });
banSchema.index({ uniqueId: 1 });

module.exports = mongoose.model("Ban", banSchema);
