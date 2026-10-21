const mongoose = require("mongoose");

//Official notices shown in the app's Messages tab (Official Notice / Official Service / Agency Responsibility)
const announcementSchema = new mongoose.Schema(
  {
    category: { type: String, enum: ["notice", "service", "agency"], required: true },
    title: { type: String, trim: true, required: true },
    body: { type: String, trim: true, default: "" },
    image: { type: String, default: "" },
    link: { type: String, trim: true, default: "" }, //optional URL (e.g. WhatsApp support)
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

announcementSchema.index({ category: 1, isActive: 1, sort: 1, createdAt: -1 });

module.exports = mongoose.model("Announcement", announcementSchema);
