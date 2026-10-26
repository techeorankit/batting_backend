const mongoose = require("mongoose");
const moment = require("moment-timezone");

const BdApplication = require("../models/bdApplication.model");
const Agency = require("../models/agency.model");
const Host = require("../models/host.model");
const History = require("../models/history.model");
const User = require("../models/user.model");
const { getConfig } = require("./royalConfig");

class BdError extends Error {}

const isBd = (user) => (user?.displayRoles || []).some((r) => r === "bd" || r === "bd_leader");

/** BD centre: agencies assigned to this BD with hosts and this month's host earnings. */
const centre = async (userId) => {
  const [user, cfg, pending] = await Promise.all([User.findById(userId).select("displayRoles").lean(), getConfig(), BdApplication.exists({ userId, status: "pending" })]);
  if (!isBd(user)) return { isBd: false, hasPendingApplication: Boolean(pending), applyNote: cfg.bdApplyNote };

  const agencies = await Agency.find({ bdUserId: userId }).select("_id name image agencyCode isBlock createdAt").lean();
  const ids = agencies.map((a) => a._id);
  const monthStart = moment().tz("Asia/Kolkata").startOf("month").toDate();

  const [hostCounts, earnings] = await Promise.all([
    Host.aggregate([{ $match: { agencyId: { $in: ids }, status: 2 } }, { $group: { _id: "$agencyId", hosts: { $sum: 1 } } }]),
    History.aggregate([{ $match: { agencyId: { $in: ids }, createdAt: { $gte: monthStart }, hostCoin: { $gt: 0 } } }, { $group: { _id: "$agencyId", hostCoins: { $sum: "$hostCoin" } } }]),
  ]);
  const hostsBy = new Map(hostCounts.map((h) => [String(h._id), h.hosts]));
  const earnBy = new Map(earnings.map((e) => [String(e._id), e.hostCoins]));

  const rows = agencies.map((a) => ({ ...a, hosts: hostsBy.get(String(a._id)) || 0, monthHostCoins: earnBy.get(String(a._id)) || 0 }));
  const monthTotal = rows.reduce((s, r) => s + r.monthHostCoins, 0);
  return {
    isBd: true,
    commissionPercent: cfg.bdCommissionPercent,
    agencies: rows,
    totals: { agencies: rows.length, hosts: rows.reduce((s, r) => s + r.hosts, 0), monthHostCoins: monthTotal, estimatedCommission: Math.floor((monthTotal * cfg.bdCommissionPercent) / 100) },
  };
};

const apply = async ({ userId, contact, message }) => {
  const user = await User.findById(userId).select("displayRoles isBlock").lean();
  if (!user || user.isBlock) throw new BdError("User not allowed.");
  if (isBd(user)) throw new BdError("You are already a BD.");
  if (await BdApplication.exists({ userId, status: "pending" })) throw new BdError("Your application is already under review.");
  const c = String(contact || "").trim().slice(0, 60);
  if (!c) throw new BdError("Please add a phone number or WhatsApp to contact you.");
  return BdApplication.create({ userId, contact: c, message: String(message || "").trim().slice(0, 500) });
};

const assignAgency = async ({ agencyId, bdUserId }) => {
  if (!mongoose.Types.ObjectId.isValid(agencyId)) throw new BdError("Invalid agency.");
  if (bdUserId) {
    const bd = await User.findById(bdUserId).select("displayRoles").lean();
    if (!isBd(bd)) throw new BdError("This user is not a BD.");
  }
  const res = await Agency.updateOne({ _id: agencyId }, { $set: { bdUserId: bdUserId || null } });
  if (res.matchedCount === 0) throw new BdError("Agency not found.");
};

module.exports = { BdError, isBd, centre, apply, assignAgency };

// ───────── Agency applications (BD Centre → Apply for agency) ─────────
const AgencyApplication = require("../models/agencyApplication.model");

const cleanText = (v, max) => String(v || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

/** A user asks to open an agency; one open application at a time. */
const applyAgency = async ({ userId, body = {}, logo = "" }) => {
  const user = await User.findById(userId).select("isBlock").lean();
  if (!user || user.isBlock) throw new BdError("User not allowed.");
  if (await AgencyApplication.exists({ userId, status: "pending" })) throw new BdError("Your agency application is already under review.");
  const agencyName = cleanText(body.agencyName, 60);
  const ownerName = cleanText(body.ownerName, 60);
  const whatsapp = cleanText(body.whatsapp, 30);
  const email = cleanText(body.email, 100).toLowerCase();
  const country = cleanText(body.country, 40);
  if (!agencyName) throw new BdError("Enter the agency name.");
  if (!ownerName) throw new BdError("Enter the owner's name.");
  if (!/^\+?[0-9 \-]{7,20}$/.test(whatsapp)) throw new BdError("Enter a valid WhatsApp / phone number.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BdError("Enter a valid email.");
  if (!country) throw new BdError("Enter the country.");
  const hosts = Math.round(Number(body.expectedHosts || 0));
  if (!Number.isFinite(hosts) || hosts < 0 || hosts > 100000) throw new BdError("Expected hosts must be a number.");
  return AgencyApplication.create({
    userId,
    agencyName,
    ownerName,
    whatsapp,
    email,
    country,
    city: cleanText(body.city, 40),
    expectedHosts: hosts,
    experience: cleanText(body.experience, 300),
    bdUniqueId: cleanText(body.bdUniqueId, 20),
    message: cleanText(body.message, 500),
    logo,
  });
};

const myAgencyApplications = (userId) => AgencyApplication.find({ userId }).sort({ createdAt: -1 }).limit(10).lean();

const listAgencyApplications = async ({ status = "pending", start = 1, limit = 20 }) => {
  const filter = ["pending", "approved", "rejected"].includes(status) ? { status } : {};
  const [data, total] = await Promise.all([
    AgencyApplication.find(filter).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).populate("userId", "name uniqueId specialId image").lean(),
    AgencyApplication.countDocuments(filter),
  ]);
  return { total, data: data.map(({ userId, ...a }) => ({ ...a, user: userId })) };
};

const decideAgencyApplication = async ({ id, approve, note }) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new BdError("Invalid application.");
  const app = await AgencyApplication.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { status: approve ? "approved" : "rejected", adminNote: cleanText(note, 300), decidedAt: new Date() } },
    { new: true },
  ).lean();
  if (!app) throw new BdError("Application not found or already decided.");
  require("./push.service").notify(app.userId, {
    title: approve ? "🎉 Agency application approved" : "Agency application",
    body: approve ? `${app.agencyName} was approved. Our team will contact you with your agency login.` : `Your application for ${app.agencyName} was not approved.${app.adminNote ? " " + app.adminNote : ""}`,
    type: "BD",
  });
  return app;
};

module.exports.applyAgency = applyAgency;
module.exports.myAgencyApplications = myAgencyApplications;
module.exports.listAgencyApplications = listAgencyApplications;
module.exports.decideAgencyApplication = decideAgencyApplication;
