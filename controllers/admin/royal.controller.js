const mongoose = require("mongoose");

const StoreItem = require("../../models/storeItem.model");
const MembershipTier = require("../../models/membershipTier.model");
const Medal = require("../../models/medal.model");
const Moment = require("../../models/moment.model");
const Family = require("../../models/family.model");
const FamilyMember = require("../../models/familyMember.model");
const User = require("../../models/user.model");
const Announcement = require("../../models/announcement.model");
const Banner = require("../../models/banner.model");
const { deleteFile } = require("../../util/deletefile");
const roleSvc = require("../../util/role.service");
const medalSvc = require("../../util/medal.service");
const momentSvc = require("../../util/moment.service");
const { STORE_CATEGORIES, MEMBERSHIP_TYPES, MEDAL_CATEGORIES, MEDAL_METRICS } = require("../../types/constant");

const fileOf = (req, field) => {
  const f = req.files?.[field]?.[0] || (req.file?.fieldname === field ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : null;
};
const removeUploads = (req) => Object.values(req.files || {}).flat().concat(req.file ? [req.file] : []).forEach((f) => deleteFile(f));
const num = (v, def) => (v === undefined || v === "" ? def : Number(v));
const bool = (v, def) => (v === undefined ? def : v === true || v === "true");
const page = (q) => ({ start: Math.max(1, parseInt(q.start) || 1), limit: Math.min(100, Math.max(1, parseInt(q.limit) || 20)) });

const fail = (res, message) => res.status(200).json({ status: false, message });
const wrap = (name, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    removeUploads(req);
    if (error?.name === "ValidationError") return fail(res, Object.values(error.errors).map((e) => e.message).join(", "));
    if (error?.code === 11000) return fail(res, "An entry with these values already exists.");
    if (error instanceof medalSvc.MedalError || error instanceof momentSvc.MomentError) return fail(res, error.message);
    console.error(`admin royal.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

/**
 * Generic catalogue CRUD for Mall items, membership tiers and medals.
 * fields: body fields copied on create/update; files: upload field names stored as paths.
 */
const crud = ({ Model, name, auditTarget, fields, files, listFilter, sort, afterSave }) => ({
  list: wrap(`${name}.list`, async (req, res) => {
    const filter = listFilter ? listFilter(req.query) : {};
    const { start, limit } = page(req.query);
    const [data, total] = await Promise.all([Model.find(filter).sort(sort).skip((start - 1) * limit).limit(limit).lean(), Model.countDocuments(filter)]);
    return res.status(200).json({ status: true, message: "Success", total, data });
  }),
  create: wrap(`${name}.create`, async (req, res) => {
    const doc = {};
    for (const [key, parse] of Object.entries(fields)) if (req.body[key] !== undefined) doc[key] = parse(req.body[key]);
    for (const f of files) if (fileOf(req, f)) doc[f] = fileOf(req, f);
    const created = await Model.create(doc);
    await roleSvc.audit(roleSvc.actorOf(req), `${auditTarget}.create`, auditTarget, created._id, { name: created.name }, req.ip);
    const extra = afterSave ? await afterSave(req, created) : "";
    return res.status(200).json({ status: true, message: `${name} created.${extra}`, data: created });
  }),
  update: wrap(`${name}.update`, async (req, res) => {
    const id = req.query.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, "Invalid id.");
    const existing = await Model.findById(id).lean();
    if (!existing) return fail(res, `${name} not found.`);
    const set = {};
    for (const [key, parse] of Object.entries(fields)) if (req.body[key] !== undefined) set[key] = parse(req.body[key]);
    for (const f of files) {
      const p = fileOf(req, f);
      if (p) {
        set[f] = p;
        if (existing[f] && !/^https?:/.test(existing[f])) deleteFile(existing[f]);
      }
    }
    const updated = await Model.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true });
    await roleSvc.audit(roleSvc.actorOf(req), `${auditTarget}.update`, auditTarget, updated._id, { changed: Object.keys(set) }, req.ip);
    const extra = afterSave ? await afterSave(req, updated) : "";
    return res.status(200).json({ status: true, message: `${name} updated.${extra}`, data: updated });
  }),
  //soft delete: catalogue rows are referenced by purchases, so they are deactivated, not removed
  remove: wrap(`${name}.remove`, async (req, res) => {
    const id = req.query.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, "Invalid id.");
    const updated = await Model.findByIdAndUpdate(id, { $set: { isActive: false } }, { new: true });
    if (!updated) return fail(res, `${name} not found.`);
    await roleSvc.audit(roleSvc.actorOf(req), `${auditTarget}.deactivate`, auditTarget, updated._id, {}, req.ip);
    return res.status(200).json({ status: true, message: `${name} deactivated.`, data: updated });
  }),
});

const str = (v) => String(v).trim();
const strList = (v) => (Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);

exports.storeItem = crud({
  Model: StoreItem,
  name: "Mall item",
  auditTarget: "StoreItem",
  fields: { category: str, name: str, price: (v) => num(v, 0), durationDays: (v) => num(v, 7), vipOnly: (v) => bool(v, false), isActive: (v) => bool(v, true), isFeatured: (v) => bool(v, false), sort: (v) => num(v, 0) },
  files: ["image", "animation"],
  listFilter: (q) => (q.category && STORE_CATEGORIES.includes(q.category) ? { category: q.category } : {}),
  sort: { category: 1, sort: 1, price: 1 },
  //"Send to user": the item also goes to that Dream ID's bag (free); a failure here keeps the saved item and says why
  afterSave: async (req, item) => {
    const dreamId = String(req.body?.giveTo || "").trim();
    if (!dreamId) return "";
    const mallGive = require("../../util/mallGive.service");
    try {
      const r = await mallGive.give({ itemId: item._id, dreamId, days: req.body?.giveDays });
      await roleSvc.audit(roleSvc.actorOf(req), "StoreItem.give", "User", r.user._id, { item: item.name, category: item.category, expiresAt: r.expiresAt }, req.ip);
      return ` Sent to ${r.user.name} (${r.user.uniqueId}) until ${r.expiresAt.toISOString().slice(0, 10)}${r.equipped ? ", now worn" : ""}.`;
    } catch (error) {
      if (error instanceof mallGive.MallGiveError) return ` Not sent: ${error.message}`;
      throw error;
    }
  },
});

//send an existing Mall item to a user
exports.giveStoreItem = wrap("giveStoreItem", async (req, res) => {
  const mallGive = require("../../util/mallGive.service");
  try {
    const r = await mallGive.give({ itemId: req.body?.itemId, dreamId: req.body?.dreamId, days: req.body?.days });
    await roleSvc.audit(roleSvc.actorOf(req), "StoreItem.give", "User", r.user._id, { item: r.item.name, category: r.item.category, expiresAt: r.expiresAt }, req.ip);
    return res.status(200).json({ status: true, message: `${r.item.name} sent to ${r.user.name} until ${r.expiresAt.toISOString().slice(0, 10)}${r.equipped ? ", now worn" : ""}.`, data: r });
  } catch (error) {
    if (error instanceof mallGive.MallGiveError) return fail(res, error.message);
    throw error;
  }
});

exports.membershipTier = crud({
  Model: MembershipTier,
  name: "Membership plan",
  auditTarget: "MembershipTier",
  fields: { type: str, level: (v) => num(v, 1), name: str, price: (v) => num(v, 0), durationDays: (v) => num(v, 30), dailyCoins: (v) => num(v, 0), privileges: strList, isActive: (v) => bool(v, true) },
  files: ["badgeImage"],
  listFilter: (q) => (q.type && MEMBERSHIP_TYPES.includes(q.type) ? { type: q.type } : {}),
  sort: { type: 1, level: 1 },
});

exports.medal = crud({
  Model: Medal,
  name: "Medal",
  auditTarget: "Medal",
  fields: { name: str, description: str, category: str, metric: str, threshold: (v) => num(v, 0), validDays: (v) => num(v, 0), isActive: (v) => bool(v, true), sort: (v) => num(v, 0) },
  files: ["image"],
  listFilter: (q) => (q.category && MEDAL_CATEGORIES.includes(q.category) ? { category: q.category } : {}),
  sort: { category: 1, sort: 1 },
});

exports.announcement = crud({
  Model: Announcement,
  name: "Announcement",
  auditTarget: "Announcement",
  fields: { category: str, title: str, body: str, link: str, isActive: (v) => bool(v, true), sort: (v) => num(v, 0) },
  files: ["image"],
  listFilter: (q) => (["notice", "service", "agency"].includes(q.category) ? { category: q.category } : {}),
  sort: { category: 1, sort: 1, createdAt: -1 },
});

//app banners (Party tab carousel); delete removes the banner and its picture
exports.banner = crud({
  Model: Banner,
  name: "Banner",
  auditTarget: "Banner",
  fields: {
    placements: (v) => [...new Set(strList(v).filter((p) => Banner.BANNER_PLACEMENTS.includes(p)))],
    title: str,
    link: str,
    isActive: (v) => bool(v, true),
    startAt: (v) => (String(v).trim() ? new Date(v) : new Date()),
    endAt: (v) => (String(v).trim() ? new Date(v) : null), //empty = no expiry
    sort: (v) => num(v, 0),
  },
  files: ["image"],
  listFilter: (q) => (Banner.BANNER_PLACEMENTS.includes(q.placement) ? { placements: q.placement } : {}),
  sort: { sort: 1, createdAt: -1 },
});
//a banner needs a picture and a place in the app; the link (optional) must be a web address; the end comes after the start
const bannerProblem = (req, needImage) => {
  const b = req.body || {};
  const link = String(b.link || "").trim();
  const when = (v) => (v === undefined || !String(v).trim() ? null : new Date(v));
  const start = when(b.startAt);
  const end = when(b.endAt);
  if (needImage && !fileOf(req, "image")) return "Choose the banner picture.";
  if (b.placements !== undefined && !strList(b.placements).some((p) => Banner.BANNER_PLACEMENTS.includes(p))) return "Choose where the banner shows: Party, Message or both.";
  if (link && !/^https:\/\//i.test(link)) return "The link must start with https://";
  if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) return "Invalid date.";
  if (end && end <= (start || new Date())) return "The end date must be after the start date.";
  return null;
};
const checkBanner = (handler, { needImage }) => (req, res, next) => {
  const problem = bannerProblem(req, needImage);
  if (problem) {
    removeUploads(req);
    return fail(res, problem);
  }
  return handler(req, res, next);
};
exports.banner.create = checkBanner(exports.banner.create, { needImage: true });
exports.banner.update = checkBanner(exports.banner.update, { needImage: false });
exports.banner.remove = wrap("Banner.remove", async (req, res) => {
  const id = req.query.id;
  if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, "Invalid id.");
  const removed = await Banner.findByIdAndDelete(id).lean();
  if (!removed) return fail(res, "Banner not found.");
  if (removed.image && !/^https?:/.test(removed.image)) deleteFile(removed.image);
  await roleSvc.audit(roleSvc.actorOf(req), "Banner.delete", "Banner", removed._id, { title: removed.title }, req.ip);
  return res.status(200).json({ status: true, message: "Banner deleted.", data: { _id: removed._id } });
});

exports.catalogueOptions = (req, res) =>
  res.status(200).json({ status: true, message: "Success", data: { storeCategories: STORE_CATEGORIES, membershipTypes: MEMBERSHIP_TYPES, medalCategories: MEDAL_CATEGORIES, medalMetrics: MEDAL_METRICS } });

exports.awardMedal = wrap("awardMedal", async (req, res) => {
  const user = await roleSvc.findUser({ userId: req.body?.userId, uniqueId: req.body?.uniqueId });
  if (!user) return fail(res, "User not found.");
  if (!mongoose.Types.ObjectId.isValid(req.body?.medalId)) return fail(res, "Invalid medal.");
  const r = await medalSvc.award({ userId: user._id, medalId: req.body.medalId, days: req.body?.days });
  await roleSvc.audit(roleSvc.actorOf(req), "medal.award", "User", user._id, { medal: r.medal.name, userUniqueId: user.uniqueId, expiresAt: r.expiresAt }, req.ip);
  return res.status(200).json({ status: true, message: `Medal awarded to ${user.name || user.uniqueId}.` });
});

exports.revokeMedal = wrap("revokeMedal", async (req, res) => {
  const user = await roleSvc.findUser({ userId: req.body?.userId, uniqueId: req.body?.uniqueId });
  if (!user) return fail(res, "User not found.");
  if (!mongoose.Types.ObjectId.isValid(req.body?.medalId)) return fail(res, "Invalid medal.");
  await medalSvc.revoke({ userId: user._id, medalId: req.body.medalId });
  await roleSvc.audit(roleSvc.actorOf(req), "medal.revoke", "User", user._id, { medalId: req.body.medalId, userUniqueId: user.uniqueId }, req.ip);
  return res.status(200).json({ status: true, message: "Medal removed." });
});

// ───────── Moments moderation ─────────
exports.listMoments = wrap("listMoments", async (req, res) => {
  const { start, limit } = page(req.query);
  const filter = {};
  if (req.query.status === "hidden") filter.isHidden = true;
  if (req.query.status === "reported") filter.reportCount = { $gt: 0 };
  const [data, total] = await Promise.all([
    Moment.find(filter).sort({ reportCount: -1, createdAt: -1 }).skip((start - 1) * limit).limit(limit).populate("userId", "name uniqueId image").lean(),
    Moment.countDocuments(filter),
  ]);
  return res.status(200).json({ status: true, message: "Success", total, data: data.map(({ userId, ...m }) => ({ ...m, author: userId })) });
});

exports.toggleMomentHidden = wrap("toggleMomentHidden", async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.query.id)) return fail(res, "Invalid id.");
  const m = await Moment.findById(req.query.id).select("isHidden").lean();
  if (!m) return fail(res, "Post not found.");
  await Moment.updateOne({ _id: m._id }, { $set: { isHidden: !m.isHidden, ...(m.isHidden ? { reportCount: 0 } : {}) } });
  await roleSvc.audit(roleSvc.actorOf(req), m.isHidden ? "moment.restore" : "moment.hide", "Moment", m._id, {}, req.ip);
  return res.status(200).json({ status: true, message: m.isHidden ? "Post restored." : "Post hidden." });
});

exports.deleteMoment = wrap("deleteMoment", async (req, res) => {
  const m = await momentSvc.remove({ momentId: req.query.id, isAdmin: true });
  (m.images || []).forEach((p) => deleteFile(p));
  await roleSvc.audit(roleSvc.actorOf(req), "moment.delete", "Moment", m._id, { author: m.userId }, req.ip);
  return res.status(200).json({ status: true, message: "Post deleted." });
});

// ───────── Families ─────────
exports.listFamilies = wrap("listFamilies", async (req, res) => {
  const { start, limit } = page(req.query);
  const filter = req.query.status === "disbanded" ? { isDisbanded: true } : { isDisbanded: false };
  const [data, total] = await Promise.all([
    Family.find(filter).sort({ contribution: -1, memberCount: -1 }).skip((start - 1) * limit).limit(limit).populate("ownerId", "name uniqueId image").lean(),
    Family.countDocuments(filter),
  ]);
  return res.status(200).json({ status: true, message: "Success", total, data: data.map(({ ownerId, ...f }) => ({ ...f, owner: ownerId })) });
});

exports.disbandFamily = wrap("disbandFamily", async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.query.id)) return fail(res, "Invalid id.");
  const fam = await Family.findOne({ _id: req.query.id, isDisbanded: false }).lean();
  if (!fam) return fail(res, "Family not found.");
  const memberIds = await FamilyMember.find({ familyId: fam._id }).distinct("userId");
  await Promise.all([
    FamilyMember.deleteMany({ familyId: fam._id }),
    Family.updateOne({ _id: fam._id }, { $set: { isDisbanded: true, memberCount: 0 } }),
    User.updateMany({ _id: { $in: memberIds } }, { $set: { familyId: null } }),
  ]);
  await roleSvc.audit(roleSvc.actorOf(req), "family.disband", "Family", fam._id, { name: fam.name, members: memberIds.length }, req.ip);
  return res.status(200).json({ status: true, message: "Family disbanded." });
});

// ───────── Settings (exchange, contact, BD, lucky wheel, family / CP costs) ─────────
const { getConfig, updateConfig } = require("../../util/royalConfig");
const BdApplication = require("../../models/bdApplication.model");
const Agency = require("../../models/agency.model");
const bdSvc = require("../../util/bd.service");

const CONFIG_NUMBERS = ["giftDiamondPercent", "coinsPerDiamond", "minExchangeDiamonds", "familyCreateCoins", "cpInviteCoins", "bdCommissionPercent", "bdAgencyCommission", "bdAgencyMinMembers", "wheelDailySpins", "referralCoins", "referralWindowDays"];
const CONFIG_STRINGS = ["ownerWhatsapp", "ownerEmail", "ownerTelegram", "ownerNote", "bdApplyNote", "cpRules", "starRules"];
const Gift = require("../../models/gift.model");

//settings plus the Mall items that can be chosen as CP weekly rewards (sold or reward-only)
exports.getSettings = wrap("getSettings", async (req, res) => {
  const [config, cpItemOptions, giftOptions] = await Promise.all([
    getConfig(),
    StoreItem.find({ category: { $ne: "special_id" } }).sort({ category: 1, sort: 1, name: 1 }).select("_id name image category isActive").lean(),
    Gift.find({ isDelete: false }).sort({ coin: 1 }).select("_id image coin type filename").lean(),
  ]);
  const roomCountries = await require("../../util/roomCountry.service").countries();
  return res.status(200).json({ status: true, message: "Success", data: { ...config, roomCountries, cpItemOptions, giftOptions } });
});

exports.updateSettings = wrap("updateSettings", async (req, res) => {
  const set = {};
  for (const k of CONFIG_NUMBERS) if (req.body?.[k] !== undefined && req.body[k] !== "") set[k] = Number(req.body[k]);
  for (const k of CONFIG_STRINGS) if (req.body?.[k] !== undefined) set[k] = String(req.body[k]).trim();
  if (req.body?.wheelEnabled !== undefined) set.wheelEnabled = req.body.wheelEnabled === true || req.body.wheelEnabled === "true";
  if (Array.isArray(req.body?.wheelPrizes)) {
    const prizes = req.body.wheelPrizes.map((p) => ({ label: String(p.label || p.coins || "").slice(0, 20), coins: Math.max(0, Number(p.coins) || 0), weight: Math.max(0, Number(p.weight) || 0) }));
    if (prizes.length < 2 || prizes.length > 12) return fail(res, "The wheel needs 2 to 12 prizes.");
    if (!prizes.some((p) => p.weight > 0)) return fail(res, "At least one prize needs a weight above 0.");
    set.wheelPrizes = prizes;
  }
  if (Array.isArray(req.body?.cpRewards)) {
    const rows = [];
    for (const r of req.body.cpRewards) {
      const rank = Number(r?.rank);
      if (![1, 2, 3].includes(rank) || !["recipient", "originator"].includes(r?.role)) return fail(res, "CP rewards need a place 1-3 and a role.");
      const items = (Array.isArray(r.items) ? r.items : []).map(String).filter((id) => mongoose.Types.ObjectId.isValid(id));
      if (items.length > 8) return fail(res, "At most 8 items per CP reward.");
      if ((await StoreItem.countDocuments({ _id: { $in: items } })) !== new Set(items).size) return fail(res, "A CP reward item no longer exists.");
      rows.push({ rank, role: r.role, items: [...new Set(items)], days: Math.min(365, Math.max(1, Math.round(Number(r.days) || 7))), coins: Math.max(0, Math.round(Number(r.coins) || 0)) });
    }
    set.cpRewards = rows;
  }
  if (Array.isArray(req.body?.starRewards)) {
    const rows = [];
    for (const r of req.body.starRewards) {
      const rank = Number(r?.rank);
      if (![1, 2, 3].includes(rank) || !["giving", "receiving"].includes(r?.list)) return fail(res, "Weekly Star rewards need a place 1-3 and a list.");
      const items = (Array.isArray(r.items) ? r.items : []).map(String).filter((id) => mongoose.Types.ObjectId.isValid(id));
      if (items.length > 8) return fail(res, "At most 8 items per Weekly Star reward.");
      if ((await StoreItem.countDocuments({ _id: { $in: items } })) !== new Set(items).size) return fail(res, "A Weekly Star reward item no longer exists.");
      rows.push({ list: r.list, rank, items: [...new Set(items)], days: Math.min(365, Math.max(1, Math.round(Number(r.days) || 7))), coins: Math.max(0, Math.round(Number(r.coins) || 0)) });
    }
    set.starRewards = rows;
  }
  if (Array.isArray(req.body?.starGiftIds)) {
    const ids = [...new Set(req.body.starGiftIds.map(String).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
    if (ids.length > 2) return fail(res, "Choose up to 2 star gifts.");
    if ((await Gift.countDocuments({ _id: { $in: ids }, isDelete: false })) !== ids.length) return fail(res, "A star gift no longer exists.");
    set.starGiftIds = ids;
  }
  //country tabs of the voice-room list in the app
  if (Array.isArray(req.body?.roomCountries)) {
    const rc = require("../../util/roomCountry.service");
    try {
      set.roomCountries = rc.normalize(req.body.roomCountries);
    } catch (error) {
      if (error instanceof rc.RoomCountryError) return fail(res, error.message);
      throw error;
    }
  }
  if (set.referralCoins !== undefined && (set.referralCoins < 0 || set.referralCoins > 1000000)) return fail(res, "Invite reward must be 0 to 1,000,000 coins.");
  if (set.referralWindowDays !== undefined && (set.referralWindowDays < 1 || set.referralWindowDays > 365)) return fail(res, "Invite code window must be 1 to 365 days.");
  for (const [k, v] of Object.entries(set)) if (typeof v === "number" && !Number.isFinite(v)) return fail(res, `${k} must be a number.`);
  const doc = await updateConfig(set);
  require("../../util/cpRank.service").clearCache();
  const starSvc = require("../../util/weeklyStar.service");
  //new star gifts apply to the running week straight away (finished weeks keep theirs)
  if (set.starGiftIds) {
    const StarWeekResult = require("../../models/starWeekResult.model");
    const { start } = require("../../util/cpRank.service").weekRange();
    if (set.starGiftIds.length === 2) await StarWeekResult.updateOne({ weekStart: start, settledAt: null }, { $set: { giftIds: set.starGiftIds } });
    else await StarWeekResult.deleteOne({ weekStart: start, settledAt: null });
    await starSvc.weekDoc(start);
  }
  starSvc.clearCache();
  await roleSvc.audit(roleSvc.actorOf(req), "settings.update", "RoyalConfig", doc._id, { changed: Object.keys(set) }, req.ip);
  return res.status(200).json({ status: true, message: "Settings saved.", data: doc });
});

// ───────── BD ─────────
exports.listBdApplications = wrap("listBdApplications", async (req, res) => {
  const { start, limit } = page(req.query);
  const status = ["pending", "approved", "rejected"].includes(req.query.status) ? req.query.status : "pending";
  const [data, total] = await Promise.all([
    BdApplication.find({ status }).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).populate("userId", "name uniqueId image").lean(),
    BdApplication.countDocuments({ status }),
  ]);
  return res.status(200).json({ status: true, message: "Success", total, data: data.map(({ userId, ...a }) => ({ ...a, user: userId })) });
});

//approve grants the BD display role (audited by the role service)
exports.decideBdApplication = wrap("decideBdApplication", async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.query.id)) return fail(res, "Invalid id.");
  const app = await BdApplication.findOne({ _id: req.query.id, status: "pending" }).lean();
  if (!app) return fail(res, "Application not found.");
  const approve = req.body?.approve === true || req.body?.approve === "true";
  if (approve) {
    const user = await User.findById(app.userId).select("_id name uniqueId").lean();
    if (!user) return fail(res, "User not found.");
    await roleSvc.grantRole({ actor: roleSvc.actorOf(req), user, role: "bd", note: "BD application approved", ip: req.ip });
  }
  await BdApplication.updateOne({ _id: app._id }, { $set: { status: approve ? "approved" : "rejected", decidedAt: new Date() } });
  require("../../util/push.service").notify(app.userId, {
    title: approve ? "🎉 You are now a BD" : "BD application",
    body: approve ? "Welcome to the BD team! Open BD centre in your profile." : "Your BD application was not approved this time.",
    type: "BD",
  });
  return res.status(200).json({ status: true, message: approve ? "Approved — BD role granted." : "Application rejected." });
});

exports.listAgenciesForBd = wrap("listAgenciesForBd", async (req, res) => {
  const { start, limit } = page(req.query);
  const search = String(req.query.search || "").trim().slice(0, 40);
  const filter = search ? { $or: [{ name: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }, { agencyCode: search }] } : {};
  const [data, total] = await Promise.all([
    Agency.find(filter).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).select("name agencyCode image bdUserId").populate("bdUserId", "name uniqueId").lean(),
    Agency.countDocuments(filter),
  ]);
  return res.status(200).json({ status: true, message: "Success", total, data: data.map(({ bdUserId, ...a }) => ({ ...a, bd: bdUserId })) });
});

exports.assignAgencyBd = wrap("assignAgencyBd", async (req, res) => {
  let bdUserId = null;
  if (req.body?.bdUniqueId) {
    const u = await roleSvc.findUser({ uniqueId: req.body.bdUniqueId });
    if (!u) return fail(res, "BD user not found.");
    bdUserId = u._id;
  }
  try {
    await bdSvc.assignAgency({ agencyId: req.body?.agencyId, bdUserId });
  } catch (error) {
    if (error instanceof bdSvc.BdError) return fail(res, error.message);
    throw error;
  }
  await roleSvc.audit(roleSvc.actorOf(req), "agency.assignBd", "Agency", req.body.agencyId, { bdUserId }, req.ip);
  return res.status(200).json({ status: true, message: bdUserId ? "BD assigned." : "BD removed." });
});

// ───────── Coin sellers ─────────
const sellerSvc = require("../../util/seller.service");

exports.listSellers = wrap("listSellers", async (req, res) => {
  return res.status(200).json({ status: true, message: "Success", data: await sellerSvc.adminList({ search: req.query.search }) });
});

const sellerAction = (name, fn) =>
  wrap(name, async (req, res) => {
    try {
      const data = await fn(req);
      return res.status(200).json({ status: true, message: data.__message, data: data.row });
    } catch (error) {
      if (error instanceof sellerSvc.SellerError || error instanceof roleSvc.RoleError) return fail(res, error.message);
      throw error;
    }
  });

//"Confirm & Issue Seller License": role + licence + initial stock for the account with this Dream ID
exports.registerSeller = sellerAction("registerSeller", async (req) => {
  const b = req.body || {};
  //discount, commission and opening coins are set by the main admin only; from staff they are ignored
  const mainAdmin = Boolean(req.admin);
  const row = await sellerSvc.register({
    actor: roleSvc.actorOf(req),
    ip: req.ip,
    uniqueId: b.uniqueId,
    type: b.type,
    name: b.name,
    parentAgency: b.parentAgency,
    whatsapp: b.whatsapp,
    discountRate: mainAdmin ? b.discountRate : 0,
    commissionRate: mainAdmin ? b.commissionRate : 0,
    initialStock: mainAdmin ? b.initialStock : 0,
    initialBalance: mainAdmin ? b.initialBalance : 0,
  });
  await roleSvc.audit(roleSvc.actorOf(req), "seller.register", "User", row.user?._id, { type: row.type, initialStock: mainAdmin ? Number(b.initialStock || 0) : 0, initialBalance: mainAdmin ? Number(b.initialBalance || 0) : 0 }, req.ip);
  return { __message: "Seller licence issued.", row };
});

exports.updateSeller = sellerAction("updateSeller", async (req) => {
  const row = await sellerSvc.updateLicence({ actor: roleSvc.actorOf(req), ip: req.ip, id: req.query.id, userId: req.query.userId, fields: req.body || {} });
  await roleSvc.audit(roleSvc.actorOf(req), "seller.update", "User", row.user?._id, { changed: Object.keys(req.body || {}) }, req.ip);
  return { __message: "Seller updated.", row };
});

//add (positive) or take back (negative) coins of a super seller's trade account
exports.adjustSellerTrade = wrap("adjustSellerTrade", async (req, res) => {
  try {
    const account = req.body?.account === "balance" ? "balance" : "trade";
    const r = await sellerSvc.adjustAccount({ userId: req.body?.userId, amount: req.body?.amount, account, note: req.body?.note });
    await roleSvc.audit(roleSvc.actorOf(req), "seller.trade", "User", req.body?.userId, { account, amount: Number(req.body?.amount), note: String(req.body?.note || "") }, req.ip);
    return res.status(200).json({ status: true, message: account === "balance" ? "Balance updated." : "Trade account updated.", data: r });
  } catch (error) {
    if (error instanceof sellerSvc.SellerError) return fail(res, error.message);
    throw error;
  }
});

//coin reset: a seller's Balance, Trade Account or both back to 0
//delete a seller: coins cleared, seller roles and licence removed
exports.deleteSeller = sellerAction("deleteSeller", async (req) => {
  const r = await sellerSvc.removeSeller({ actor: roleSvc.actorOf(req), ip: req.ip, userId: req.query.userId, note: req.query.note });
  await roleSvc.audit(roleSvc.actorOf(req), "seller.delete", "User", r.userId, { cleared: r.cleared }, req.ip);
  return { __message: "Seller deleted.", row: r };
});

exports.resetSeller = sellerAction("resetSeller", async (req) => {
  const b = req.body || {};
  const account = ["balance", "trade"].includes(b.account) ? b.account : "all";
  const r = await sellerSvc.resetAccount({ userId: b.userId, account, note: b.note });
  await roleSvc.audit(roleSvc.actorOf(req), "seller.reset", "User", b.userId, { account, cleared: r.cleared, note: String(b.note || "") }, req.ip);
  const total = Object.values(r.cleared).reduce((s, v) => s + v, 0);
  return { __message: total ? `${total} coins cleared.` : "Already at 0.", row: r };
});

// ───────── Agency applications ─────────
exports.listAgencyApplications = wrap("listAgencyApplications", async (req, res) => {
  const { start, limit } = page(req.query);
  const r = await bdSvc.listAgencyApplications({ status: req.query.status, start, limit });
  return res.status(200).json({ status: true, message: "Success", total: r.total, data: r.data });
});

exports.decideAgencyApplication = wrap("decideAgencyApplication", async (req, res) => {
  try {
    const approve = req.body?.approve === true || req.body?.approve === "true";
    const app = await bdSvc.decideAgencyApplication({ id: req.query.id, approve, note: req.body?.note });
    await roleSvc.audit(roleSvc.actorOf(req), approve ? "agencyApplication.approve" : "agencyApplication.reject", "AgencyApplication", app._id, { agencyName: app.agencyName }, req.ip);
    return res.status(200).json({ status: true, message: approve ? "Application approved." : "Application rejected.", data: app });
  } catch (error) {
    if (error instanceof bdSvc.BdError) return fail(res, error.message);
    throw error;
  }
});

// ───────── BD list / add / remove ─────────
const bdAction = (name, fn) =>
  wrap(name, async (req, res) => {
    try {
      const r = await fn(req);
      return res.status(200).json({ status: true, message: r.__message || "Success", data: r.data });
    } catch (error) {
      if (error instanceof bdSvc.BdError || error instanceof roleSvc.RoleError) return fail(res, error.message);
      throw error;
    }
  });

exports.listBds = bdAction("listBds", async (req) => ({ data: await bdSvc.listBds({ search: req.query.search }) }));

exports.addBd = bdAction("addBd", async (req) => {
  const b = req.body || {};
  const r = await bdSvc.addBd({ actor: roleSvc.actorOf(req), ip: req.ip, uniqueId: b.uniqueId, role: b.role, days: b.days, note: b.note });
  return { __message: `${r.user.name || r.user.uniqueId} is now ${r.role === "bd_leader" ? "a BD Leader" : "a BD"}.`, data: r };
});

exports.removeBd = bdAction("removeBd", async (req) => {
  const r = await bdSvc.removeBd({ actor: roleSvc.actorOf(req), ip: req.ip, userId: req.body?.userId, keepAgencies: req.body?.keepAgencies !== false });
  return { __message: "BD removed.", data: r };
});

// ───────── App navigation (bottom bar and top header bar) ─────────
const navSvc = require("../../util/appNav.service");
const navFiles = (req, names) => Object.fromEntries(names.map((n) => [n, fileOf(req, n)]).filter(([, p]) => p));
const dropOld = (before, after, names) => {
  for (const n of names) if (before?.[n] && before[n] !== after?.[n] && !/^https?:/.test(before[n])) deleteFile(before[n]);
};
const navWrap = (name, fn) =>
  wrap(name, async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof navSvc.AppNavError) {
        removeUploads(req);
        return fail(res, error.message);
      }
      throw error;
    }
  });

exports.appNav = {
  list: navWrap("appNav.list", async (req, res) => res.status(200).json({ status: true, message: "Success", data: await navSvc.list(req.query.bar || "bottom") })),
  create: navWrap("appNav.create", async (req, res) => {
    const item = await navSvc.create(req.body, navFiles(req, ["icon", "activeIcon"]));
    await roleSvc.audit(roleSvc.actorOf(req), "AppNav.create", "AppNavItem", item._id, { bar: item.bar, label: item.label, screen: item.screen }, req.ip);
    return res.status(200).json({ status: true, message: "Item added.", data: item });
  }),
  update: navWrap("appNav.update", async (req, res) => {
    const { existing, updated } = await navSvc.update(req.query.id, req.body, navFiles(req, ["icon", "activeIcon"]));
    dropOld(existing, updated, ["icon", "activeIcon"]);
    await roleSvc.audit(roleSvc.actorOf(req), "AppNav.update", "AppNavItem", updated._id, { bar: updated.bar, label: updated.label }, req.ip);
    return res.status(200).json({ status: true, message: "Item saved.", data: updated });
  }),
  remove: navWrap("appNav.remove", async (req, res) => {
    const removed = await navSvc.remove(req.query.id);
    dropOld(removed, {}, ["icon", "activeIcon"]);
    await roleSvc.audit(roleSvc.actorOf(req), "AppNav.delete", "AppNavItem", removed._id, { bar: removed.bar, label: removed.label }, req.ip);
    return res.status(200).json({ status: true, message: "Item deleted.", data: { _id: removed._id } });
  }),
  reorder: navWrap("appNav.reorder", async (req, res) => {
    await navSvc.reorder(req.body?.bar, req.body?.ids);
    await roleSvc.audit(roleSvc.actorOf(req), "AppNav.reorder", "AppNavItem", null, { bar: req.body?.bar }, req.ip);
    return res.status(200).json({ status: true, message: "Order saved." });
  }),
  style: navWrap("appNav.style", async (req, res) => {
    const { existing, style } = await navSvc.saveStyle(req.query.bar || req.body?.bar, req.body, navFiles(req, ["backgroundImage"]));
    dropOld(existing, style, ["backgroundImage"]);
    await roleSvc.audit(roleSvc.actorOf(req), "AppNav.style", "AppNavStyle", style._id, { bar: style.bar }, req.ip);
    return res.status(200).json({ status: true, message: "Look saved.", data: style });
  }),
};
