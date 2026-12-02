const mongoose = require("mongoose");
const Notification = require("../../models/notification.model");

exports.list = async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 30, 1), 100);
    const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 10000);
    const filter = { user: req.user.userId };
    const [items, unread] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Notification.countDocuments({ ...filter, readAt: null }),
    ]);
    return res.json({ status: true, data: { items, unread, hasMore: items.length === limit } });
  } catch (error) {
    console.error("Notification list failed:", error);
    return res.status(500).json({ status: false, message: "Unable to load notifications." });
  }
};

exports.markRead = async (req, res) => {
  try {
    const { id, all } = req.body || {};
    if (all !== true && !mongoose.isValidObjectId(id)) return res.status(400).json({ status: false, message: "Invalid notification." });
    const filter = { user: req.user.userId, readAt: null, ...(all === true ? {} : { _id: id }) };
    const result = await Notification.updateMany(filter, { $set: { readAt: new Date() } });
    return res.json({ status: true, data: { updated: result.modifiedCount } });
  } catch (error) {
    console.error("Notification read failed:", error);
    return res.status(500).json({ status: false, message: "Unable to update notifications." });
  }
};
