const mongoose = require("mongoose");

const Report = require("../models/report.model");
const Host = require("../models/host.model");

class ComplaintError extends Error {}

const CATEGORIES = ["Abusive behaviour", "Fake profile", "Asked for money", "Inappropriate content", "Call / chat issue", "Other"];

/** Complaint by the signed-in user against a host (stored as a Report, visible on the admin Report page). */
const fileComplaint = async ({ userId, hostUniqueId, category, details, evidenceImage }) => {
  const id = String(hostUniqueId || "").trim();
  if (!id) throw new ComplaintError("Enter the host ID.");
  if (!CATEGORIES.includes(category)) throw new ComplaintError("Choose a complaint type.");
  const text = String(details || "").trim().slice(0, 1000);
  if (text.length < 10) throw new ComplaintError("Please describe the problem (at least 10 characters).");

  const host = await Host.findOne({ uniqueId: id }).select("_id name userId").lean();
  if (!host) throw new ComplaintError("No host with this ID.");
  if (String(host.userId) === String(userId)) throw new ComplaintError("You cannot complain about yourself.");

  if (await Report.exists({ reporterId: userId, reporterRole: "user", targetId: host._id, targetRole: "host", status: 1 })) {
    throw new ComplaintError("You already have an open complaint about this host.");
  }
  return Report.create({ reporterId: userId, reporterRole: "user", targetId: host._id, targetRole: "host", reason: `${category}: ${text}`, category, evidenceImage: evidenceImage || "" });
};

const myComplaints = async (userId) => {
  const rows = await Report.find({ reporterId: new mongoose.Types.ObjectId(String(userId)), reporterRole: "user", targetRole: "host" }).sort({ createdAt: -1 }).limit(50).lean();
  const hosts = await Host.find({ _id: { $in: rows.map((r) => r.targetId) } }).select("_id name image uniqueId").lean();
  const byId = new Map(hosts.map((h) => [String(h._id), h]));
  return rows.map((r) => ({ _id: r._id, category: r.category, reason: r.reason, evidenceImage: r.evidenceImage, status: r.status === 2 ? "solved" : "pending", createdAt: r.createdAt, host: byId.get(String(r.targetId)) || null }));
};

module.exports = { ComplaintError, CATEGORIES, fileComplaint, myComplaints };
