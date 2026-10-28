//Agency (family) levels and EXP, all set in the admin panel: members' gift coins in rooms give EXP (× the EXP rate),
//admins can add / take / set EXP, and the level reached sets the agency's member cap.
const mongoose = require("mongoose");

const FamilyLevel = require("../models/familyLevel.model");
const Family = require("../models/family.model");
const { getConfig, updateConfig } = require("./royalConfig");
const { guildLog } = require("./guildLog");

class FamilyLevelError extends Error {}

const DEFAULT_RULES = [
  "1. Members' gift coins sent in party rooms give the agency EXP.",
  "2. With more EXP the agency reaches a higher level and can take more members.",
  "3. Apply to an agency to join it; the Patriarch or an admin accepts you.",
  "4. A user belongs to one agency at a time.",
].join("\n");

//C → B → A → S → SS, as the reference screens (member caps 20 / 30 / 45 / 70 / 100)
const DEFAULT_LEVELS = [
  { name: "C", exp: 0, maxMembers: 20, color: "#b5651d" },
  { name: "B", exp: 1000000, maxMembers: 30, color: "#8e8e93" },
  { name: "A", exp: 5000000, maxMembers: 45, color: "#d4a017" },
  { name: "S", exp: 20000000, maxMembers: 70, color: "#7b3fe4" },
  { name: "SS", exp: 50000000, maxMembers: 100, color: "#e0245e" },
];

let cache = null;
let cachedAt = 0;
const levels = async () => {
  if (cache && Date.now() - cachedAt < 30 * 1000) return cache;
  cache = await FamilyLevel.find({}).sort({ exp: 1 }).lean();
  cachedAt = Date.now();
  return cache;
};
const clearCache = () => {
  cache = null;
};

/** level reached with this EXP, the next one, and the bar: "0 / 1000000" */
const infoOf = (exp, list) => {
  const value = Math.max(0, Math.floor(Number(exp) || 0));
  let index = 0;
  list.forEach((l, i) => {
    if (value >= l.exp) index = i;
  });
  const level = list[index] || null;
  const next = list[index + 1] || null;
  const show = (l, i) => (l ? { _id: l._id, name: l.name, exp: l.exp, maxMembers: l.maxMembers, badge: l.badge || "", color: l.color || "", index: i + 1 } : null);
  return { exp: value, level: show(level, index), next: show(next, index + 1), target: next ? next.exp : level ? Math.max(level.exp, value) : value, isMax: !next };
};

const levelOfExp = async (exp) => infoOf(exp, await levels());

/** the member cap follows the level (never below the members it already has) */
const syncCap = async (familyId) => {
  const f = await Family.findById(familyId).select("exp memberCount maxMembers").lean();
  if (!f) return null;
  const { level } = infoOf(f.exp, await levels());
  if (!level) return f;
  const cap = Math.max(level.maxMembers, f.memberCount || 0);
  if (cap !== f.maxMembers) await Family.updateOne({ _id: f._id }, { $set: { maxMembers: cap } });
  return { ...f, maxMembers: cap };
};

const syncAllCaps = async () => {
  const list = await levels();
  for (const [i, l] of list.entries()) {
    const upper = list[i + 1]?.exp;
    //the first level also takes agencies below its EXP (there are none when it is 0)
    const range = { ...(i === 0 ? {} : { $gte: l.exp }), ...(upper !== undefined ? { $lt: upper } : {}) };
    const filter = { isDisbanded: false, ...(Object.keys(range).length ? { exp: range } : {}) };
    await Family.updateMany(filter, [{ $set: { maxMembers: { $max: [l.maxMembers, "$memberCount"] } } }]);
  }
};

/** gift coins sent by a member → agency EXP (× the EXP rate); the cap moves with a new level */
const addGiftExp = async (familyId, coins) => {
  const rate = Number((await getConfig()).familyExpPerCoin ?? 1);
  const gain = Math.floor(Math.max(0, Number(coins) || 0) * Math.max(0, rate));
  if (gain <= 0) return null;
  const before = await Family.findOneAndUpdate({ _id: familyId, isDisbanded: false }, { $inc: { exp: gain } }, { new: false, projection: { exp: 1 } }).lean();
  if (!before) return null;
  const list = await levels();
  if (infoOf(before.exp, list).level?.name !== infoOf(before.exp + gain, list).level?.name) await syncCap(familyId);
  return gain;
};

// ───────── Admin ─────────

const checkLevel = async (body, exceptId = null) => {
  const name = String(body.name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 12);
  if (!name) throw new FamilyLevelError("Enter the level name (for example C).");
  const exp = parseInt(String(body.exp ?? "").replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(exp) || exp < 0 || exp > 1e13) throw new FamilyLevelError("Enter the EXP needed (0 or more).");
  const maxMembers = parseInt(body.maxMembers, 10);
  if (!Number.isFinite(maxMembers) || maxMembers < 2 || maxMembers > 1000) throw new FamilyLevelError("Max members must be 2 to 1000.");
  const others = await FamilyLevel.find(exceptId ? { _id: { $ne: exceptId } } : {}).lean();
  if (others.some((l) => l.exp === exp)) throw new FamilyLevelError("Another level already needs this EXP.");
  if (others.some((l) => l.name.toLowerCase() === name.toLowerCase())) throw new FamilyLevelError(`Level ${name} already exists.`);
  if (exp !== 0 && !others.some((l) => l.exp === 0)) throw new FamilyLevelError("The first level must need 0 EXP.");
  const color = /^#[0-9a-f]{6}$/i.test(String(body.color || "")) ? String(body.color) : "#b5651d";
  return { name, exp, maxMembers, color };
};

/** levels with how many agencies are on each */
const adminLevels = async () => {
  const list = await FamilyLevel.find({}).sort({ exp: 1 }).lean();
  const counts = await Promise.all(list.map((l, i) => Family.countDocuments({ isDisbanded: false, exp: { $gte: i === 0 ? 0 : l.exp, ...(list[i + 1] ? { $lt: list[i + 1].exp } : {}) } })));
  return list.map((l, i) => ({ ...l, agencies: counts[i] }));
};

const createLevel = async (body, badge) => {
  const data = await checkLevel(body);
  const row = await FamilyLevel.create({ ...data, badge: badge || "" });
  clearCache();
  await syncAllCaps();
  return row.toObject();
};

const updateLevel = async (id, body, badge) => {
  const row = await FamilyLevel.findById(mongoose.Types.ObjectId.isValid(id) ? id : null);
  if (!row) throw new FamilyLevelError("Level not found.");
  const data = await checkLevel(body, row._id);
  if (row.exp === 0 && data.exp !== 0) throw new FamilyLevelError("The first level must stay at 0 EXP.");
  Object.assign(row, data);
  if (badge) row.badge = badge;
  if (body.removeBadge === true || body.removeBadge === "true") row.badge = "";
  await row.save();
  clearCache();
  await syncAllCaps();
  return row.toObject();
};

const removeLevel = async (id) => {
  const row = await FamilyLevel.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!row) throw new FamilyLevelError("Level not found.");
  if (row.exp === 0) throw new FamilyLevelError("The first level (0 EXP) cannot be deleted; edit it instead.");
  await FamilyLevel.deleteOne({ _id: row._id });
  clearCache();
  await syncAllCaps();
  return row;
};

const settings = async () => {
  const c = await getConfig();
  return { expPerCoin: c.familyExpPerCoin ?? 1, rules: c.familyRules || DEFAULT_RULES };
};

const saveSettings = async (body) => {
  const set = {};
  if (body.expPerCoin !== undefined) {
    const rate = Number(body.expPerCoin);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1000) throw new FamilyLevelError("EXP per coin must be 0 to 1000.");
    set.familyExpPerCoin = rate;
  }
  if (body.rules !== undefined) set.familyRules = String(body.rules).slice(0, 3000);
  await updateConfig(set);
  return settings();
};

/** add / take / set an agency's EXP from the panel; recorded in the Anchor operation record */
const adjustExp = async ({ actor, id, mode, amount, note }) => {
  const family = await Family.findOne({ _id: mongoose.Types.ObjectId.isValid(id) ? id : null, isDisbanded: false }).lean();
  if (!family) throw new FamilyLevelError("This agency has no guild page yet.");
  const n = parseInt(String(amount ?? "").replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(n) || n < 0 || n > 1e13) throw new FamilyLevelError("Enter the EXP amount.");
  const before = family.exp || 0;
  const after = mode === "set" ? n : mode === "subtract" ? Math.max(0, before - n) : before + n;
  if (mode !== "set" && n === 0) throw new FamilyLevelError("Enter more than 0 EXP.");
  await Family.updateOne({ _id: family._id }, { $set: { exp: after } });
  await syncCap(family._id);
  const list = await levels();
  const [a, b] = [infoOf(before, list).level?.name, infoOf(after, list).level?.name];
  const detail = `EXP ${before.toLocaleString("en-US")} → ${after.toLocaleString("en-US")}${a !== b ? ` (Level ${a} → ${b})` : ""}${note ? ` · ${String(note).slice(0, 100)}` : ""} · Guild information`;
  await guildLog({ family, type: "edit", operator: actor, detail });
  return { _id: family._id, exp: after, ...infoOf(after, list) };
};

/** First start: the default levels; agencies from before levels start with EXP = their contribution */
const ensureDefaults = async () => {
  let created = false;
  if (!(await FamilyLevel.exists({}))) {
    await FamilyLevel.insertMany(DEFAULT_LEVELS);
    created = true;
  }
  const old = await Family.updateMany({ exp: { $exists: false } }, [{ $set: { exp: { $ifNull: ["$contribution", 0] } } }]);
  clearCache();
  if (created || old.modifiedCount) {
    await syncAllCaps();
    console.log("Agency levels ready.");
  }
  return created;
};

module.exports = { FamilyLevelError, DEFAULT_RULES, levels, infoOf, levelOfExp, syncCap, syncAllCaps, addGiftExp, adminLevels, createLevel, updateLevel, removeLevel, settings, saveSettings, adjustExp, ensureDefaults, clearCache };
