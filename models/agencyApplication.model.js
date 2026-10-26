const mongoose = require("mongoose");

//request from a user to open an agency (BD Centre → Apply for agency); reviewed in the admin panel
const agencyApplicationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    agencyName: { type: String, trim: true, required: true },
    ownerName: { type: String, trim: true, default: "" },
    whatsapp: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    country: { type: String, trim: true, default: "" },
    city: { type: String, trim: true, default: "" },
    expectedHosts: { type: Number, default: 0, min: 0 },
    experience: { type: String, trim: true, default: "" }, //apps / agencies worked with before
    bdUniqueId: { type: String, trim: true, default: "" }, //the BD who referred them (optional)
    message: { type: String, trim: true, default: "" },
    logo: { type: String, default: "" },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    adminNote: { type: String, trim: true, default: "" },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

agencyApplicationSchema.index({ status: 1, createdAt: -1 });
agencyApplicationSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("AgencyApplication", agencyApplicationSchema);
