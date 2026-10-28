const mongoose = require("mongoose");

//One host's salary for one month (settled at the start of the next month). The amounts are kept as they were paid.
const payeeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    usd: { type: Number, default: 0 },
    crystals: { type: Number, default: 0 },
    paid: { type: Boolean, default: false },
  },
  { _id: false },
);

const salaryRecordSchema = new mongoose.Schema(
  {
    month: { type: String, required: true }, //YYYY-MM (India time)
    type: { type: String, enum: ["live", "audio"], required: true },
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: "Host", required: true },
    hostUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: "Agency", default: null },
    level: { type: Number, default: 0 },
    income: { type: Number, default: 0 }, //gift coins received in the month
    validDays: { type: Number, default: 0 },
    host: { type: payeeSchema, default: () => ({}) },
    agency: { type: payeeSchema, default: () => ({}) },
    bd: { type: payeeSchema, default: () => ({}) },
    totalUsd: { type: Number, default: 0 },
    status: { type: String, enum: ["pending", "paid"], default: "pending" },
    settledBy: { type: String, default: "auto" }, //auto | admin email
  },
  { timestamps: true, versionKey: false },
);

salaryRecordSchema.index({ month: 1, hostId: 1 }, { unique: true });
salaryRecordSchema.index({ month: 1, createdAt: -1 });
salaryRecordSchema.index({ hostUserId: 1, month: -1 });

module.exports = mongoose.model("SalaryRecord", salaryRecordSchema);
