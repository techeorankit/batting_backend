const mongoose = require("mongoose");

//Host salary policy: one table for live-streaming hosts and one for audio (party room) hosts. A host reaches a level when, in one
//month, they received at least `target` gift coins and were on air at least `hours` hours on at least `days` days.
//Salaries are in US dollars and are paid in crystals (royalConfig.crystalsPerDollar) at the start of the next month.
const levelSchema = new mongoose.Schema(
  {
    level: { type: Number, min: 1, max: 100, required: true },
    days: { type: Number, min: 0, max: 31, default: 0 },
    hours: { type: Number, min: 0, max: 24, default: 0 },
    target: { type: Number, min: 0, required: true }, //gift coins received in the month
    hostSalary: { type: Number, min: 0, default: 0 },
    agencySalary: { type: Number, min: 0, default: 0 },
    bdSalary: { type: Number, min: 0, default: 0 },
  },
  { _id: false },
);

const salaryPolicySchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["live", "audio"], required: true, unique: true },
    title: { type: String, trim: true, default: "" },
    levels: { type: [levelSchema], default: [] },
    rules: { type: [String], default: [] }, //the numbered policy points
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

module.exports = mongoose.model("SalaryPolicy", salaryPolicySchema);
