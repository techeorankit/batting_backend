//User Salary: the live-host and audio-host salary policies (15 levels each), each host's month (gift coins received, days on air),
//and the monthly settlement that pays the host, their agency owner and the agency's BD in crystals.
const mongoose = require("mongoose");

const SalaryPolicy = require("../models/salaryPolicy.model");
const SalaryRecord = require("../models/salaryRecord.model");
const Host = require("../models/host.model");
const Agency = require("../models/agency.model");
const Family = require("../models/family.model");
const User = require("../models/user.model");
const History = require("../models/history.model");
const HostTime = require("../models/hostTime.model");
const LiveBroadcastHistory = require("../models/liveBroadcastHistory.model");
const crystal = require("./crystal.service");
const { getConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

class SalaryError extends Error {}

const IST = 5.5 * 3600 * 1000;
const TYPES = ["live", "audio"];
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const money = (v) => Math.round(Number(v || 0) * 100) / 100;

/** IST month "YYYY-MM" */
const monthKey = (at = new Date()) => new Date(new Date(at).getTime() + IST).toISOString().slice(0, 7);
const shiftMonth = (month, by) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
const validMonth = (month) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""));
/** UTC instants of the IST month [start, end) */
const monthRange = (month) => ({ start: new Date(Date.parse(`${month}-01T00:00:00Z`) - IST), end: new Date(Date.parse(`${shiftMonth(month, 1)}-01T00:00:00Z`) - IST) });

// ───────── Policies ─────────

//the client's tables: level, days, hours a day, target, host / agency / BD salary ($)
const DEFAULT_LEVELS = [
  [1, 25, 2, 20000, 1.7, 0.3, 0.15],
  [2, 25, 2, 40000, 3.4, 0.6, 0.3],
  [3, 25, 2, 80000, 6.8, 1.2, 0.6],
  [4, 25, 2, 160000, 13.6, 2.4, 1.2],
  [5, 20, 2, 320000, 27.2, 4.8, 2.4],
  [6, 20, 2, 640000, 54.4, 9.6, 4.8],
  [7, 20, 2, 1280000, 108.8, 19.2, 9.6],
  [8, 25, 2, 2560000, 217.6, 38.4, 19.2],
  [9, 25, 2, 5120000, 435.2, 76.8, 38.4],
  [10, 15, 2, 10240000, 870.4, 153.6, 76.8],
  [11, 10, 2, 20480000, 1740.8, 307.2, 153.6],
  [12, 10, 2, 40960000, 3481.6, 614.4, 307.2],
  [13, 5, 2, 69632000, 6963.2, 1228.8, 614.4],
  [14, 5, 2, 139264000, 13926.4, 2457.6, 1228.8],
  [15, 5, 2, 278528000, 27852.8, 4915.2, 2457.6],
].map(([level, days, hours, target, hostSalary, agencySalary, bdSalary]) => ({ level, days, hours, target, hostSalary, agencySalary, bdSalary }));

const DEFAULT_RULES = [
  "Host Target 100% Gifting Added User gets 25% exchange",
  "Crystals are sent to the host and agent with the gift right away. The target salary for host and agent is paid monthly. 1 dollar = 4,800 crystals. Host can withdraw through the Super Coins Seller.",
  "The agent should active and verify the host. If any host in the agency receives a refund, the official team will deduct the refund amount from the agent.",
  "Duplicate accounts are not allowed. If found, the work will be cancelled.",
];
const DEFAULT_TITLES = { live: "Live Streaming Host Policy", audio: "Audio Chat Room Host Policy" };

const ensureDefaults = async () => {
  for (const type of TYPES) {
    await SalaryPolicy.updateOne({ type }, { $setOnInsert: { type, title: DEFAULT_TITLES[type], levels: DEFAULT_LEVELS, rules: DEFAULT_RULES, isActive: true } }, { upsert: true });
  }
};

const withTotals = (p) => ({ ...p, levels: [...(p.levels || [])].sort((a, b) => a.level - b.level).map((l) => ({ ...l, totalSalary: money(l.hostSalary + l.agencySalary + l.bdSalary) })) });

const policies = async () => {
  const list = await SalaryPolicy.find({ type: { $in: TYPES } }).lean();
  return TYPES.map((t) => list.find((p) => p.type === t)).filter(Boolean).map(withTotals);
};

const num = (v, name, { min = 0, max = 1e12 } = {}) => {
  const n = Number(v);
  if (v === "" || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) throw new SalaryError(`${name} must be a number from ${min} to ${max}.`);
  return n;
};

/** Saves one table. Levels must be numbered 1, 2, 3 … with no gaps. */
const savePolicy = async (type, body = {}) => {
  if (!TYPES.includes(type)) throw new SalaryError("Unknown policy.");
  const raw = Array.isArray(body.levels) ? body.levels : [];
  if (!raw.length) throw new SalaryError("Add at least one level.");
  if (raw.length > 50) throw new SalaryError("At most 50 levels.");
  const levels = raw.map((l, i) => {
    const at = `Level ${i + 1}`;
    return {
      level: i + 1,
      days: Math.round(num(l.days, `${at}: days`, { max: 31 })),
      hours: num(l.hours, `${at}: hours`, { max: 24 }),
      target: Math.round(num(l.target, `${at}: host target`, { min: 1 })),
      hostSalary: money(num(l.hostSalary, `${at}: host salary`, { max: 1e7 })),
      agencySalary: money(num(l.agencySalary, `${at}: agency salary`, { max: 1e7 })),
      bdSalary: money(num(l.bdSalary, `${at}: BD salary`, { max: 1e7 })),
    };
  });
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].target <= levels[i - 1].target) throw new SalaryError(`Level ${i + 1}: the host target must be higher than level ${i}.`);
  }
  const rules = (Array.isArray(body.rules) ? body.rules : []).map((r) => clean(r, 400)).filter(Boolean).slice(0, 10);
  const set = { levels, rules, title: clean(body.title, 80) || DEFAULT_TITLES[type] };
  if (body.isActive !== undefined) set.isActive = body.isActive === true || body.isActive === "true";
  const doc = await SalaryPolicy.findOneAndUpdate({ type }, { $set: set }, { new: true, upsert: true, runValidators: true }).lean();
  return withTotals(doc);
};

const settings = async () => {
  const c = await getConfig();
  return { crystalsPerDollar: c.crystalsPerDollar ?? 4800, giftCrystalPercent: c.giftCrystalPercent ?? 100, coinsPerCrystal: c.coinsPerCrystal ?? 1, sellerCoinsPerCrystal: c.sellerCoinsPerCrystal ?? 1, minCrystalWithdraw: c.minCrystalWithdraw ?? 48000, minCrystalTransfer: c.minCrystalTransfer ?? 4800, minCrystalRecharge: c.minCrystalRecharge ?? 49000, crystalWithdrawFromDay: c.crystalWithdrawFromDay ?? 1, crystalWithdrawTips: c.crystalWithdrawTips ?? "", salaryAutoPay: c.salaryAutoPay !== false, salaryPaysHost: c.salaryPaysHost === true, withdrawNeedsAgency: true };
};

const saveSettings = async (body = {}) => {
  const set = {};
  if (body.crystalsPerDollar !== undefined) set.crystalsPerDollar = Math.round(num(body.crystalsPerDollar, "Crystals per dollar", { min: 1, max: 1e7 }));
  if (body.giftCrystalPercent !== undefined) set.giftCrystalPercent = num(body.giftCrystalPercent, "Gift crystals %", { max: 1000 });
  if (body.coinsPerCrystal !== undefined) set.coinsPerCrystal = num(body.coinsPerCrystal, "Coins per crystal", { max: 1000 });
  if (body.sellerCoinsPerCrystal !== undefined) set.sellerCoinsPerCrystal = num(body.sellerCoinsPerCrystal, "Seller coins per crystal", { max: 1000 });
  if (body.minCrystalWithdraw !== undefined) set.minCrystalWithdraw = Math.round(num(body.minCrystalWithdraw, "Official withdraw minimum", { min: 1 }));
  if (body.minCrystalTransfer !== undefined) set.minCrystalTransfer = Math.round(num(body.minCrystalTransfer, "Transfer minimum", { min: 1 }));
  if (body.minCrystalRecharge !== undefined) set.minCrystalRecharge = Math.round(num(body.minCrystalRecharge, "Recharge minimum", { min: 1 }));
  if (body.crystalWithdrawFromDay !== undefined) set.crystalWithdrawFromDay = Math.round(num(body.crystalWithdrawFromDay, "Withdraw opens on day", { min: 1, max: 28 }));
  if (body.crystalWithdrawTips !== undefined) set.crystalWithdrawTips = String(body.crystalWithdrawTips).replace(/[\u0000-\u0009\u000b-\u001f]/g, " ").trim().slice(0, 2000);
  if (body.salaryAutoPay !== undefined) set.salaryAutoPay = body.salaryAutoPay === true || body.salaryAutoPay === "true";
  if (body.salaryPaysHost !== undefined) set.salaryPaysHost = body.salaryPaysHost === true || body.salaryPaysHost === "true";
  if (body.withdrawNeedsAgency !== undefined) set.withdrawNeedsAgency = true;
  await require("./royalConfig").updateConfig(set);
  return settings();
};

// ───────── A host's month ─────────

/** the highest level whose target and days (with at least `hours` on air) are both met */
const levelOf = (policy, income, dayMinutes) => {
  const levels = [...(policy?.levels || [])].sort((a, b) => b.level - a.level);
  const daysWith = (hours) => dayMinutes.filter((m) => m >= hours * 60).length;
  for (const l of levels) {
    const validDays = daysWith(l.hours);
    if (income >= l.target && validDays >= l.days) return { level: l, validDays };
  }
  const first = levels[levels.length - 1];
  return { level: null, validDays: first ? daysWith(first.hours) : 0 };
};

/** approved agency hosts (a user account linked) */
const salaryHosts = (match = {}) =>
  Host.find({ status: 2, isFake: { $ne: true }, agencyId: { $ne: null }, userId: { $ne: null }, ...match }).select("_id userId agencyId name uniqueId").lean();

/**
 * Every host's month: type (from the agency's Voice / Live type), gift coins received, minutes on air per day, level and salary.
 * Audio hosts: party-room gifts and mic minutes. Live hosts: live-stream gifts and broadcast time.
 */
const compute = async (month, match = {}) => {
  const { start, end } = monthRange(month);
  const [hosts, list] = await Promise.all([salaryHosts(match), policies()]);
  if (!hosts.length) return [];
  const byType = new Map(list.map((p) => [p.type, p]));
  const agencyIds = [...new Set(hosts.map((h) => String(h.agencyId)))].map((id) => new mongoose.Types.ObjectId(id));
  const [agencies, families] = await Promise.all([
    Agency.find({ _id: { $in: agencyIds } }).select("_id name agencyCode ownerUserId bdUserId").lean(),
    Family.find({ agencyId: { $in: agencyIds }, isDisbanded: { $ne: true } }).select("agencyId familyType").lean(),
  ]);
  const agencyOf = new Map(agencies.map((a) => [String(a._id), a]));
  const typeOf = new Map(families.map((f) => [String(f.agencyId), f.familyType === "live" ? "live" : "audio"]));
  const typed = hosts.map((h) => ({ ...h, type: typeOf.get(String(h.agencyId)) || "audio" }));
  const audio = typed.filter((h) => h.type === "audio");
  const live = typed.filter((h) => h.type === "live");

  const [audioIncome, liveIncome, mic, broadcasts] = await Promise.all([
    audio.length
      ? History.aggregate([
          { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: audio.map((h) => h.userId) }, createdAt: { $gte: start, $lt: end } } },
          { $group: { _id: "$receiverUserId", coins: { $sum: "$userCoin" } } },
        ])
      : [],
    live.length
      ? History.aggregate([
          { $match: { type: HISTORY_TYPE.GIFT_IN_LIVE, hostId: { $in: live.map((h) => h._id) }, createdAt: { $gte: start, $lt: end } } },
          { $group: { _id: "$hostId", coins: { $sum: "$userCoin" } } },
        ])
      : [],
    audio.length ? HostTime.find({ userId: { $in: audio.map((h) => h.userId) }, day: { $gte: `${month}-01`, $lt: `${shiftMonth(month, 1)}-01` } }).select("userId minutes").lean() : [],
    live.length ? LiveBroadcastHistory.find({ hostId: { $in: live.map((h) => h._id) }, createdAt: { $gte: start, $lt: end } }).select("hostId duration createdAt").lean() : [],
  ]);

  const income = new Map([...audioIncome, ...liveIncome].map((r) => [String(r._id), r.coins]));
  const minutes = new Map(); //key -> [minutes per day]
  for (const t of mic) {
    const k = String(t.userId);
    if (!minutes.has(k)) minutes.set(k, []);
    minutes.get(k).push(t.minutes || 0);
  }
  const liveDays = new Map(); //hostId -> Map(day -> minutes)
  for (const b of broadcasts) {
    const [hh, mm, ss] = String(b.duration || "0:0:0").split(":").map((x) => parseInt(x, 10) || 0);
    const day = new Date(new Date(b.createdAt).getTime() + IST).toISOString().slice(0, 10);
    const k = String(b.hostId);
    if (!liveDays.has(k)) liveDays.set(k, new Map());
    const m = liveDays.get(k);
    m.set(day, (m.get(day) || 0) + hh * 60 + mm + ss / 60);
  }

  return typed.map((h) => {
    const key = h.type === "audio" ? String(h.userId) : String(h._id);
    const coins = income.get(key) || 0;
    const days = h.type === "audio" ? minutes.get(key) || [] : [...(liveDays.get(key)?.values() || [])];
    const policy = byType.get(h.type);
    const active = policy && policy.isActive !== false;
    const { level, validDays } = active ? levelOf(policy, coins, days) : { level: null, validDays: 0 };
    const agency = agencyOf.get(String(h.agencyId)) || null;
    return {
      hostId: h._id,
      hostUserId: h.userId,
      hostName: h.name,
      type: h.type,
      agency,
      income: coins,
      validDays,
      level: level?.level || 0,
      hostSalary: level?.hostSalary || 0,
      agencySalary: level?.agencySalary || 0,
      bdSalary: level?.bdSalary || 0,
      totalUsd: money((level?.hostSalary || 0) + (level?.agencySalary || 0) + (level?.bdSalary || 0)),
    };
  });
};

const userCols = "_id name image uniqueId specialId";
const attachUsers = async (rows, pick) => {
  const ids = [...new Set(rows.flatMap(pick).filter(Boolean).map(String))];
  const users = await User.find({ _id: { $in: ids } }).select(userCols).lean();
  return new Map(users.map((u) => [String(u._id), u]));
};

/** admin: this month so far (or any month) for every host, highest income first */
const preview = async ({ month = monthKey(), q = "", type = "", page = 1, limit = 50 } = {}) => {
  if (!validMonth(month)) throw new SalaryError("Choose a month.");
  let rows = await compute(month);
  if (TYPES.includes(type)) rows = rows.filter((r) => r.type === type);
  const users = await attachUsers(rows, (r) => [r.hostUserId, r.agency?.ownerUserId, r.agency?.bdUserId]);
  const term = clean(q, 40).toLowerCase();
  let out = rows.map((r) => ({ ...r, user: users.get(String(r.hostUserId)) || null, agencyOwner: users.get(String(r.agency?.ownerUserId)) || null, bd: users.get(String(r.agency?.bdUserId)) || null }));
  if (term) out = out.filter((r) => [r.user?.name, r.user?.uniqueId, r.user?.specialId, r.agency?.name, r.agency?.agencyCode].some((v) => String(v || "").toLowerCase().includes(term)));
  out.sort((a, b) => b.level - a.level || b.income - a.income);
  const settled = await SalaryRecord.countDocuments({ month });
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  return {
    month,
    isCurrent: month === monthKey(),
    settled,
    total: out.length,
    qualified: out.filter((r) => r.level > 0).length,
    totalUsd: money(out.reduce((s, r) => s + r.totalUsd, 0)),
    rows: out.slice((p - 1) * l, p * l),
  };
};

// ───────── Settlement ─────────

const ROLES = [
  ["host", "hostSalary", (r) => r.hostUserId],
  ["agency", "agencySalary", (r) => r.agency?.ownerUserId],
  ["bd", "bdSalary", (r) => r.agency?.bdUserId],
];

/**
 * Pays a finished month: one record per qualified host, crystals to the agency owner and the BD, and to the host only
 * when salaryPaysHost is on (hosts normally get their gift crystals 1:1 the moment a gift arrives, so no second payment).
 * Safe to run again: a paid record is skipped and each credit has its own request ID.
 */
const settle = async (month, by = "auto") => {
  if (!validMonth(month)) throw new SalaryError("Choose a month.");
  if (month >= monthKey()) throw new SalaryError("A month can be paid only after it ends.");
  const cfg = await settings();
  const rows = (await compute(month)).filter((r) => r.level > 0);
  let paid = 0;
  let skipped = 0;
  let crystals = 0;
  for (const r of rows) {
    let rec;
    try {
      rec = await SalaryRecord.create({
        month,
        type: r.type,
        hostId: r.hostId,
        hostUserId: r.hostUserId,
        agencyId: r.agency?._id || null,
        level: r.level,
        income: r.income,
        validDays: r.validDays,
        totalUsd: r.totalUsd,
        settledBy: by,
        ...Object.fromEntries(
          ROLES.map(([role, field, who]) => [role, { userId: who(r) || null, usd: r[field], crystals: role === "host" && !cfg.salaryPaysHost ? 0 : Math.round(r[field] * cfg.crystalsPerDollar) }]),
        ),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      rec = await SalaryRecord.findOne({ month, hostId: r.hostId });
    }
    if (rec.status === "paid") {
      skipped += 1;
      continue;
    }
    for (const [role] of ROLES) {
      const payee = rec[role];
      if (!payee?.userId || payee.crystals <= 0 || payee.paid) continue;
      await crystal.credit({
        userId: payee.userId,
        crystals: payee.crystals,
        type: "salary",
        channel: role,
        requestId: `salary:${month}:${rec.hostId}:${role}`,
        note: `${month} ${rec.type === "live" ? "live" : "audio"} host salary, level ${rec.level} ($${payee.usd})`,
      });
      crystals += payee.crystals;
      await SalaryRecord.updateOne({ _id: rec._id }, { $set: { [`${role}.paid`]: true } });
    }
    await SalaryRecord.updateOne({ _id: rec._id }, { $set: { status: "paid" } });
    paid += 1;
  }
  return { month, paid, skipped, crystals };
};

/** cron (1st of the month, India time): pays last month when auto pay is on */
const autoSettle = async () => {
  if (!(await settings()).salaryAutoPay) return null;
  return settle(shiftMonth(monthKey(), -1), "auto");
};

const records = async ({ month = "", q = "", page = 1, limit = 50 } = {}) => {
  const filter = {};
  if (month) {
    if (!validMonth(month)) throw new SalaryError("Choose a month.");
    filter.month = month;
  }
  const term = clean(q, 40);
  if (term) {
    const users = await User.find({ $or: [{ uniqueId: term }, { specialId: term }, { name: { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }] }).select("_id").limit(200).lean();
    const ids = users.map((u) => u._id);
    filter.$or = [{ hostUserId: { $in: ids } }, { "agency.userId": { $in: ids } }, { "bd.userId": { $in: ids } }];
  }
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const [total, list, sum] = await Promise.all([
    SalaryRecord.countDocuments(filter),
    SalaryRecord.find(filter).sort({ month: -1, totalUsd: -1 }).skip((p - 1) * l).limit(l).lean(),
    SalaryRecord.aggregate([{ $match: filter }, { $group: { _id: null, usd: { $sum: "$totalUsd" } } }]),
  ]);
  const users = await attachUsers(list, (r) => [r.hostUserId, r.agency?.userId, r.bd?.userId]);
  const agencies = await Agency.find({ _id: { $in: list.map((r) => r.agencyId).filter(Boolean) } }).select("_id name agencyCode").lean();
  const agencyOf = new Map(agencies.map((a) => [String(a._id), a]));
  return {
    total,
    totalUsd: money(sum[0]?.usd || 0),
    records: list.map((r) => ({
      ...r,
      user: users.get(String(r.hostUserId)) || null,
      agencyInfo: agencyOf.get(String(r.agencyId)) || null,
      agencyOwner: users.get(String(r.agency?.userId)) || null,
      bdUser: users.get(String(r.bd?.userId)) || null,
    })),
  };
};

/** app: the host's own month so far and their policy */
const mine = async (userId) => {
  const user = await User.findById(userId).select("_id isHost hostId").lean();
  const month = monthKey();
  const host = user?.hostId ? await Host.findOne({ _id: user.hostId, userId: user._id }).select("_id").lean() : null;
  const row = host ? (await compute(month, { _id: host._id }))[0] || null : null;
  const list = await policies();
  const type = row?.type || "audio";
  const history = await SalaryRecord.find({ $or: [{ hostUserId: userId }, { "agency.userId": userId }, { "bd.userId": userId }] }).sort({ month: -1 }).limit(12).lean();
  return {
    month,
    isHost: Boolean(row),
    type,
    level: row?.level || 0,
    income: row?.income || 0,
    validDays: row?.validDays || 0,
    policy: list.find((p) => p.type === type) || null,
    history: history.map((r) => {
      const role = String(r.hostUserId) === String(userId) ? "host" : String(r.agency?.userId) === String(userId) ? "agency" : "bd";
      return { month: r.month, type: r.type, level: r.level, role, usd: r[role]?.usd || 0, crystals: r[role]?.crystals || 0, status: r.status };
    }),
  };
};

/**
 * Withdraw screen: this month's salary so far from the policy chart, for every role the user has. Host: their own level
 * and the next one. Agency: the agency salary of every host in the agencies they own. BD: the BD salary of every host in
 * the agencies assigned to them in BD Centre. Paid as crystals at the start of the next month.
 */
const estimate = async (userId) => {
  const id = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : null;
  const user = id && (await User.findById(id).select("_id hostId displayRoles").lean());
  if (!user) return null;
  const month = monthKey();
  const [owned, assigned, host, cfg, list] = await Promise.all([
    Agency.find({ ownerUserId: user._id }).select("_id").lean(),
    Agency.find({ bdUserId: user._id }).select("_id").lean(),
    user.hostId ? Host.findOne({ _id: user.hostId, userId: user._id }).select("_id").lean() : null,
    settings(),
    policies(),
  ]);
  const agencyIds = [...new Set([...owned, ...assigned].map((a) => String(a._id)))].map((a) => new mongoose.Types.ObjectId(a));
  const or = [...(host ? [{ _id: host._id }] : []), ...(agencyIds.length ? [{ agencyId: { $in: agencyIds } }] : [])];
  const rows = or.length ? await compute(month, { $or: or }) : [];
  const me = String(user._id);
  const toCrystals = (usd) => Math.round(usd * cfg.crystalsPerDollar);
  const roles = [];

  const mineRow = rows.find((r) => String(r.hostUserId) === me);
  if (mineRow) {
    const levels = list.find((p) => p.type === mineRow.type)?.levels || [];
    const next = levels.find((l) => l.level > mineRow.level) || null;
    roles.push({
      role: "host",
      type: mineRow.type,
      level: mineRow.level,
      income: mineRow.income,
      validDays: mineRow.validDays,
      usd: money(mineRow.hostSalary),
      crystals: toCrystals(mineRow.hostSalary),
      //off: the host got their gift crystals right away, the chart only shows the level
      paidBySalary: cfg.salaryPaysHost,
      next: next ? { level: next.level, target: next.target, days: next.days, hours: next.hours, usd: next.hostSalary, coinsNeeded: Math.max(0, next.target - mineRow.income) } : null,
    });
  }
  const sumRole = (role, field, match) => {
    const mine = rows.filter(match);
    const usd = money(mine.reduce((s, r) => s + r[field], 0));
    roles.push({ role, hosts: mine.length, qualified: mine.filter((r) => r.level > 0).length, income: mine.reduce((s, r) => s + r.income, 0), usd, crystals: toCrystals(usd), paidBySalary: true });
  };
  if (owned.length) sumRole("agency", "agencySalary", (r) => String(r.agency?.ownerUserId) === me);
  if (assigned.length || require("./bd.service").isBd(user)) sumRole("bd", "bdSalary", (r) => String(r.agency?.bdUserId) === me);

  //what the monthly payout will bring (a host share that is not paid is left out)
  const totalUsd = money(roles.filter((r) => r.paidBySalary).reduce((s, r) => s + r.usd, 0));
  return { month, crystalsPerDollar: cfg.crystalsPerDollar, giftCrystalPercent: cfg.giftCrystalPercent, salaryPaysHost: cfg.salaryPaysHost, roles, totalUsd, totalCrystals: toCrystals(totalUsd) };
};

module.exports = {
  SalaryError,
  estimate,
  TYPES,
  DEFAULT_LEVELS,
  monthKey,
  shiftMonth,
  monthRange,
  ensureDefaults,
  policies,
  savePolicy,
  settings,
  saveSettings,
  levelOf,
  compute,
  preview,
  settle,
  autoSettle,
  records,
  mine,
};
