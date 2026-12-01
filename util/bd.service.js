const mongoose = require("mongoose");
const moment = require("moment-timezone");

const BdApplication = require("../models/bdApplication.model");
const Agency = require("../models/agency.model");
const Host = require("../models/host.model");
const History = require("../models/history.model");
const User = require("../models/user.model");
const Family = require("../models/family.model");
const { getConfig } = require("./royalConfig");

class BdError extends Error {}

const isBd = (user) => (user?.displayRoles || []).some((r) => r === "bd" || r === "bd_leader");

/** BD centre: agencies assigned to this BD with hosts and this month's host earnings. */
const centre = async (userId) => {
  const [user, cfg, pending] = await Promise.all([User.findById(userId).select("displayRoles").lean(), getConfig(), BdApplication.exists({ userId, status: "pending" })]);
  //BDs are added by the admin (BD Management); the app shows BD Centre only to them, so others get no apply form
  if (!isBd(user)) return { isBd: false, canApply: false, hasPendingApplication: Boolean(pending), applyNote: cfg.bdApplyNote };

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

const BD_BY_ADMIN = "BDs are added by the admin. BD Centre opens once the admin adds you.";

//applying from the app is closed: the admin adds BDs. Kept for the record and for old app builds.
const apply = async ({ userId }) => {
  const user = await User.findById(userId).select("displayRoles isBlock").lean();
  if (!user || user.isBlock) throw new BdError("User not allowed.");
  if (isBd(user)) throw new BdError("You are already a BD.");
  throw new BdError(BD_BY_ADMIN);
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

// ───────── BD Center: a BD opens an agency in the app ─────────

const USER_ID_RE = /^[0-9A-Za-z]{3,20}$/;
const userByPublicId = (id) => User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id name uniqueId specialId image country isBlock").lean();

/**
 * Creates the agency at once: owner + at least N member accounts (Dream IDs, one per line),
 * linked to this BD. Members who are hosts without an agency join it immediately.
 */
const createAgencyByBd = async ({ bdUserId, ownerId, ownerNickname, memberIds, whatsapp, familyType }) => {
  const bd = await User.findById(bdUserId).select("displayRoles isBlock").lean();
  if (!bd || bd.isBlock || !isBd(bd)) throw new BdError("Only BDs can open agencies.");
  const cfg = await getConfig();
  const minMembers = cfg.bdAgencyMinMembers || 3;

  const oid = cleanText(ownerId, 20);
  const nickname = cleanText(ownerNickname, 40);
  const phone = cleanText(whatsapp, 25);
  if (!USER_ID_RE.test(oid)) throw new BdError("Please enter the Agency Owner ID.");
  if (!nickname) throw new BdError("Please enter the Agency Owner nickname.");
  if (!/^\+?[0-9 \-]{7,20}$/.test(phone)) throw new BdError("Please enter a valid Agency Owner WhatsApp.");
  //Audio (voice) or Live agency, as when a user creates an agency in the app; it picks the salary policy
  if (!["voice", "live"].includes(familyType)) throw new BdError("Please choose the agency type: Audio or Live.");

  const raw = (Array.isArray(memberIds) ? memberIds : String(memberIds || "").split(/[\s,;]+/)).map((s) => cleanText(s, 20)).filter(Boolean);
  const ids = [...new Set(raw)].filter((id) => id !== oid);
  if (ids.length < minMembers) throw new BdError(`Please fill in at least ${minMembers} Agency Member IDs.`);
  if (ids.length > 200) throw new BdError("At most 200 member IDs at once.");

  const owner = await userByPublicId(oid);
  if (!owner || owner.isBlock) throw new BdError("No user with this Agency Owner ID.");
  if (await Agency.exists({ ownerUserId: owner._id })) throw new BdError("This user already owns an agency.");

  const members = await User.find({ $or: [{ uniqueId: { $in: ids } }, { specialId: { $in: ids } }], isBlock: false }).select("_id uniqueId specialId").lean();
  const found = new Set(members.flatMap((m) => [m.uniqueId, m.specialId].filter(Boolean)));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new BdError(`These IDs were not found: ${missing.slice(0, 10).join(", ")}`);
  const memberIdsObj = [...new Map(members.map((m) => [String(m._id), m._id])).values()];

  //a member belongs to one agency
  const taken = await Agency.find({ memberUserIds: { $in: memberIdsObj } }).select("memberUserIds").lean();
  if (taken.length) {
    const takenSet = new Set(taken.flatMap((a) => a.memberUserIds.map(String)));
    const clash = members.filter((m) => takenSet.has(String(m._id))).map((m) => m.specialId || m.uniqueId);
    throw new BdError(`Already in another agency: ${clash.slice(0, 10).join(", ")}`);
  }
  const hostsElsewhere = await Host.find({ userId: { $in: memberIdsObj }, agencyId: { $ne: null } }).select("userId").lean();
  if (hostsElsewhere.length) {
    const clashIds = new Set(hostsElsewhere.map((h) => String(h.userId)));
    const clash = members.filter((m) => clashIds.has(String(m._id))).map((m) => m.specialId || m.uniqueId);
    throw new BdError(`These hosts already belong to an agency: ${clash.slice(0, 10).join(", ")}`);
  }

  //the agency also gets its Family page in the app; the owner may not already be in a family
  const familySvc = require("./family.service");
  if (await familySvc.membershipOf(owner._id)) throw new BdError("The Agency Owner is already in an agency. They must leave it first.");

  const agency = await Agency.create({
    agencyCode: await require("./generateAgencyCode")(),
    name: nickname,
    ownerUserId: owner._id,
    memberUserIds: memberIdsObj,
    whatsapp: phone,
    bdUserId,
    commissionType: 1,
    commission: cfg.bdAgencyCommission ?? 10,
    image: owner.image || "",
    country: String(owner.country || "").toLowerCase(),
    description: "Opened by BD in the app",
  });
  //hosts among the members join right away
  await Host.updateMany({ userId: { $in: memberIdsObj }, agencyId: null }, { $set: { agencyId: agency._id } });

  let familyResult = null;
  try {
    familyResult = await familySvc.createForAgency({ agency, ownerId: owner._id, memberIds: memberIdsObj, bdUserId, image: owner.image || "", familyType });
  } catch (error) {
    if (!(error instanceof familySvc.FamilyError)) throw error;
    //no half-made agency: undo it when the family page cannot be made
    await Host.updateMany({ agencyId: agency._id }, { $set: { agencyId: null } });
    await Agency.deleteOne({ _id: agency._id });
    throw new BdError(error.message);
  }
  const skippedIds = new Set((familyResult.skipped || []).map(String));
  const skipped = members.filter((m) => skippedIds.has(String(m._id))).map((m) => m.specialId || m.uniqueId);
  const { notify } = require("./push.service");
  notify(owner._id, { title: "🏠 Your agency is ready", body: `${nickname} was opened for you with ${memberIdsObj.length} members. Find it under Agency in your profile.`, type: "FAMILY", extra: { familyId: String(familyResult.family._id) } });
  return {
    agency: { _id: agency._id, name: agency.name, agencyCode: agency.agencyCode },
    family: { _id: familyResult.family._id, familyId: familyResult.family.familyId },
    members: memberIdsObj.length,
    skipped,
  };
};

/** BD Record: agencies of this BD with income, members and salaries between two dates. */
const record = async ({ bdUserId, from, to }) => {
  const user = await User.findById(bdUserId).select("displayRoles").lean();
  if (!isBd(user)) throw new BdError("Only BDs have a BD record.");
  const tz = "Asia/Kolkata";
  const start = from && moment.tz(from, "YYYY-MM-DD", true, tz).isValid() ? moment.tz(from, "YYYY-MM-DD", tz).startOf("day") : moment().tz(tz).startOf("month");
  const endDay = to && moment.tz(to, "YYYY-MM-DD", true, tz).isValid() ? moment.tz(to, "YYYY-MM-DD", tz) : moment().tz(tz);
  if (endDay.isBefore(start)) throw new BdError("The end date is before the start date.");
  const end = endDay.clone().endOf("day");

  const cfg = await getConfig();
  const rate = Number(global.settingJSON?.minCoinsToConvert) || 0; //coins per 1 currency unit
  const money = (coins) => (rate > 0 ? Math.round((coins / rate) * 100) / 100 : 0);

  const agencies = await Agency.find({ bdUserId }).sort({ createdAt: -1 }).select("_id name agencyCode ownerUserId memberUserIds createdAt isBlock").lean();
  const ids = agencies.map((a) => a._id);
  const [sums, hosts, owners, families] = await Promise.all([
    History.aggregate([
      { $match: { agencyId: { $in: ids }, createdAt: { $gte: start.toDate(), $lte: end.toDate() } } },
      { $group: { _id: "$agencyId", income: { $sum: { $ifNull: ["$hostCoin", 0] } }, agent: { $sum: { $ifNull: ["$agencyCoin", 0] } } } },
    ]),
    Host.find({ agencyId: { $in: ids }, status: 2 }).select("agencyId userId").lean(),
    User.find({ _id: { $in: agencies.map((a) => a.ownerUserId).filter(Boolean) } }).select("_id uniqueId specialId").lean(),
    Family.find({ agencyId: { $in: ids }, isDisbanded: { $ne: true } }).select("agencyId familyType").lean(),
  ]);
  const typeBy = new Map(families.map((f) => [String(f.agencyId), f.familyType === "live" ? "live" : "voice"]));
  const sumBy = new Map(sums.map((s) => [String(s._id), s]));
  const ownerBy = new Map(owners.map((o) => [String(o._id), o]));
  const hostsBy = new Map();
  for (const h of hosts) hostsBy.set(String(h.agencyId), [...(hostsBy.get(String(h.agencyId)) || []), h]);

  const rows = agencies.map((a) => {
    const s = sumBy.get(String(a._id));
    const agencyHosts = hostsBy.get(String(a._id)) || [];
    const memberSet = new Set([...(a.memberUserIds || []).map(String), ...agencyHosts.map((h) => String(h.userId)).filter((v) => v !== "null")]);
    const owner = a.ownerUserId ? ownerBy.get(String(a.ownerUserId)) : null;
    return {
      _id: a._id,
      name: a.name,
      displayId: owner ? owner.specialId || owner.uniqueId : a.agencyCode,
      familyType: typeBy.get(String(a._id)) || "voice",
      createdAt: a.createdAt,
      income: Math.round(s?.income || 0),
      members: memberSet.size,
      hosts: agencyHosts.length,
      agentSalary: money(s?.agent || 0),
      isBlock: Boolean(a.isBlock),
    };
  });
  const income = rows.reduce((t, r) => t + r.income, 0);
  return {
    from: start.format("YYYY-MM-DD"),
    to: endDay.format("YYYY-MM-DD"),
    currency: global.settingJSON?.currency?.symbol || "$",
    totals: {
      agencies: rows.length,
      newAgencies: agencies.filter((a) => a.createdAt >= start.toDate() && a.createdAt <= end.toDate()).length,
      bdSalary: money((income * (cfg.bdCommissionPercent || 0)) / 100),
      agentSalary: Math.round(rows.reduce((t, r) => t + r.agentSalary, 0) * 100) / 100,
      hosts: rows.reduce((t, r) => t + r.hosts, 0),
    },
    minMembers: cfg.bdAgencyMinMembers || 3,
    agencies: rows,
  };
};

module.exports.createAgencyByBd = createAgencyByBd;
module.exports.record = record;

// ───────── Admin: BD list / add / remove ─────────

const BD_ROLES = ["bd", "bd_leader"];

/** BDs and BD leaders with their agencies, hosts and this month's host coins. */
const listBds = async ({ search = "" } = {}) => {
  const q = cleanText(search, 20);
  const filter = { displayRoles: { $in: BD_ROLES } };
  if (q) filter.$or = [{ uniqueId: q }, { specialId: q }];
  const users = await User.find(filter).sort({ createdAt: -1 }).limit(300).select("_id name image uniqueId specialId displayRoles isBlock").lean();
  const ids = users.map((u) => u._id);
  const monthStart = moment().tz("Asia/Kolkata").startOf("month").toDate();
  const agencies = await Agency.find({ bdUserId: { $in: ids } }).select("_id bdUserId").lean();
  const agencyIds = agencies.map((a) => a._id);
  const [hosts, earnings] = await Promise.all([
    Host.aggregate([{ $match: { agencyId: { $in: agencyIds }, status: 2 } }, { $group: { _id: "$agencyId", n: { $sum: 1 } } }]),
    History.aggregate([{ $match: { agencyId: { $in: agencyIds }, createdAt: { $gte: monthStart }, hostCoin: { $gt: 0 } } }, { $group: { _id: "$agencyId", coins: { $sum: "$hostCoin" } } }]),
  ]);
  const hostsBy = new Map(hosts.map((h) => [String(h._id), h.n]));
  const coinsBy = new Map(earnings.map((e) => [String(e._id), e.coins]));
  return users.map((u) => {
    const mine = agencies.filter((a) => String(a.bdUserId) === String(u._id));
    return {
      user: { _id: u._id, name: u.name, image: u.image, uniqueId: u.uniqueId, specialId: u.specialId || "" },
      role: (u.displayRoles || []).includes("bd_leader") ? "bd_leader" : "bd",
      isBlock: Boolean(u.isBlock),
      agencies: mine.length,
      hosts: mine.reduce((s, a) => s + (hostsBy.get(String(a._id)) || 0), 0),
      monthHostCoins: Math.round(mine.reduce((s, a) => s + (coinsBy.get(String(a._id)) || 0), 0)),
    };
  });
};

/** Admin makes the account with this Dream ID a BD (or BD Leader); one BD role at a time. */
const addBd = async ({ actor, ip, uniqueId, role = "bd", days, note }) => {
  if (!BD_ROLES.includes(role)) throw new BdError("Choose BD or BD Leader.");
  const id = cleanText(uniqueId, 20);
  if (!id) throw new BdError("Enter the user's Dream ID.");
  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id name uniqueId isBlock displayRoles").lean();
  if (!user) throw new BdError("No user with this Dream ID.");
  if (user.isBlock) throw new BdError("This user is blocked.");
  const roleSvc = require("./role.service");
  const r = await roleSvc.grantRole({ actor, user, role, days, note: cleanText(note, 200) || "BD added from BD Management", ip });
  //switching BD ↔ BD Leader keeps a single BD badge
  const other = role === "bd" ? "bd_leader" : "bd";
  const UserRole = require("../models/userRole.model");
  for (const g of await UserRole.find({ userId: user._id, role: other, ...roleSvc.activeFilter() }).select("_id").lean()) {
    await roleSvc.revokeRole({ actor, grantId: g._id, ip });
  }
  //an open BD application is settled by this
  await BdApplication.updateMany({ userId: user._id, status: "pending" }, { $set: { status: "approved", decidedAt: new Date() } });
  require("./push.service").notify(user._id, { title: "🎉 You are now a BD", body: "Open BD Centre in your profile to open agencies.", type: "BD" });
  return { user: { _id: user._id, name: user.name, uniqueId: user.uniqueId }, role, displayRoles: r.displayRoles };
};

/** Removes the BD / BD Leader role; their agencies stay, without a BD. */
const removeBd = async ({ actor, ip, userId, keepAgencies = true }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new BdError("Invalid user.");
  const roleSvc = require("./role.service");
  const UserRole = require("../models/userRole.model");
  const grants = await UserRole.find({ userId, role: { $in: BD_ROLES }, ...roleSvc.activeFilter() }).select("_id").lean();
  if (!grants.length) throw new BdError("This user is not a BD.");
  for (const g of grants) await roleSvc.revokeRole({ actor, grantId: g._id, ip });
  if (!keepAgencies) await Agency.updateMany({ bdUserId: userId }, { $set: { bdUserId: null } });
  return { removed: grants.length };
};

module.exports.listBds = listBds;
module.exports.addBd = addBd;
module.exports.removeBd = removeBd;
