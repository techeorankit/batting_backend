//Crystals ("My Crystals Coin"): the salary wallet. Paid in by the monthly salary; taken out by Recharge By Salary (to coins),
//Withdraw With Super Coins Seller / My Host Agent (crystals go to them, they pay the user) and Official Withdraw (paid by the admin).
const mongoose = require("mongoose");

const User = require("../models/user.model");
const Host = require("../models/host.model");
const Agency = require("../models/agency.model");
const Family = require("../models/family.model");
const CoinSeller = require("../models/coinSeller.model");
const CrystalLog = require("../models/crystalLog.model");
const CrystalWithdraw = require("../models/crystalWithdraw.model");
const PaymentMethod = require("../models/paymentMethod.model");
const coin = require("./coin.service");
const { getConfig } = require("./royalConfig");
const { HISTORY_TYPE } = require("../types/constant");

class CrystalError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(String(v)) : null);
const usdOf = (crystals, rate) => Math.round((crystals / (rate || 4800)) * 100) / 100;
const userCols = "_id name image uniqueId specialId";
const SELLER_ROLES = ["coin_seller", "super_coin_seller"];
const validRequestId = (r) => typeof r === "string" && r.length > 0 && r.length <= 64;

const rates = async () => {
  const c = await getConfig();
  return { crystalsPerDollar: c.crystalsPerDollar || 4800, coinsPerCrystal: c.coinsPerCrystal ?? 1, minWithdraw: c.minCrystalWithdraw || 48000, minTransfer: c.minCrystalTransfer || 4800 };
};

const amountOf = (v) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) throw new CrystalError("Enter the number of crystals.");
  return n;
};

/** adds crystals once per requestId */
const credit = async ({ userId, crystals, type, requestId, channel = "", otherUserId = null, note = "", coins = 0 }) => {
  const n = Math.round(Number(crystals));
  if (!Number.isFinite(n) || n <= 0) throw new CrystalError("Invalid amount.");
  let log;
  try {
    log = await CrystalLog.create({ userId, type, crystals: n, channel, otherUserId, note, coins, requestId });
  } catch (error) {
    if (error?.code === 11000) return { duplicate: true };
    throw error;
  }
  const user = await User.findByIdAndUpdate(userId, { $inc: { crystals: n } }, { new: true, projection: { crystals: 1 } }).lean();
  await CrystalLog.updateOne({ _id: log._id }, { $set: { balance: user?.crystals || 0 } });
  return { duplicate: false, crystals: user?.crystals || 0 };
};

/** takes crystals once per requestId; never below zero */
const debit = async ({ userId, crystals, type, requestId, channel = "", otherUserId = null, note = "", coins = 0 }) => {
  let log;
  try {
    log = await CrystalLog.create({ userId, type, crystals: -crystals, channel, otherUserId, note, coins, requestId });
  } catch (error) {
    if (error?.code === 11000) return { duplicate: true };
    throw error;
  }
  const user = await User.findOneAndUpdate({ _id: userId, crystals: { $gte: crystals } }, { $inc: { crystals: -crystals } }, { new: true, projection: { crystals: 1 } }).lean();
  if (!user) {
    await CrystalLog.deleteOne({ _id: log._id });
    throw new CrystalError("You don't have enough crystals.");
  }
  await CrystalLog.updateOne({ _id: log._id }, { $set: { balance: user.crystals } });
  return { duplicate: false, crystals: user.crystals, logId: log._id };
};

// ───────── Who can receive ─────────

/** "My Host Agent": the owner of the host's agency, or of the user's agency (guild) */
const agentOf = async (userId) => {
  const user = await User.findById(userId).select("_id hostId familyId").lean();
  if (!user) return null;
  let ownerId = null;
  if (user.hostId) {
    const host = await Host.findOne({ _id: user.hostId, userId: user._id }).select("agencyId").lean();
    if (host?.agencyId) ownerId = (await Agency.findById(host.agencyId).select("ownerUserId").lean())?.ownerUserId || null;
  }
  if (!ownerId && user.familyId) ownerId = (await Family.findOne({ _id: user.familyId, isDisbanded: { $ne: true } }).select("ownerId").lean())?.ownerId || null;
  if (!ownerId || String(ownerId) === String(user._id)) return null;
  return User.findOne({ _id: ownerId, isBlock: false }).select(userCols).lean();
};

/** super coin sellers with an active licence */
const superSellers = async () => {
  const users = await User.find({ displayRoles: "super_coin_seller", isBlock: false }).sort({ wealth: -1 }).limit(100).select(userCols).lean();
  const licences = await CoinSeller.find({ userId: { $in: users.map((u) => u._id) } }).select("userId name whatsapp isActive").lean();
  const byUser = new Map(licences.map((l) => [String(l.userId), l]));
  return users.filter((u) => byUser.get(String(u._id))?.isActive !== false).map((u) => ({ ...u, sellerName: byUser.get(String(u._id))?.name || "", whatsapp: byUser.get(String(u._id))?.whatsapp || "" }));
};

// ───────── App ─────────

const wallet = async (userId) => {
  const [user, r, agent, methods, pending] = await Promise.all([
    User.findById(userId).select("crystals").lean(),
    rates(),
    agentOf(userId),
    PaymentMethod.find({ isActive: true }).sort({ createdAt: 1 }).select("_id name image details").lean(),
    CrystalWithdraw.findOne({ userId, status: "pending" }).select("_id crystals usd paymentMethod createdAt").lean(),
  ]);
  const crystals = user?.crystals || 0;
  return { crystals, usd: usdOf(crystals, r.crystalsPerDollar), ...r, agent, paymentMethods: methods, pendingWithdraw: pending };
};

const recharge = async ({ userId, crystals, requestId }) => {
  if (!validRequestId(requestId)) throw new CrystalError("requestId is required.");
  const n = amountOf(crystals);
  const r = await rates();
  const coins = Math.floor(n * r.coinsPerCrystal);
  if (coins <= 0) throw new CrystalError("Recharge By Salary is turned off.");
  const out = await debit({ userId, crystals: n, type: "recharge", requestId, coins, note: `${n} crystals to ${coins} coins` });
  if (out.duplicate) return { duplicate: true };
  const c = await coin.credit({ userId, amount: coins, requestId: `crystal-recharge:${requestId}`, type: HISTORY_TYPE.CRYSTAL_RECHARGE, fields: { price: n, validityType: "crystals" } });
  return { duplicate: false, crystals: out.crystals, coins, coin: c.coin };
};

/** Withdraw With Super Coins Seller (channel seller) or With My Host Agent (channel agent): the crystals go to them */
const transfer = async ({ userId, toUserId, channel, crystals, requestId }) => {
  if (!validRequestId(requestId)) throw new CrystalError("requestId is required.");
  if (!["seller", "agent"].includes(channel)) throw new CrystalError("Choose who to withdraw with.");
  const n = amountOf(crystals);
  const r = await rates();
  if (n < r.minTransfer) throw new CrystalError(`Minimum is ${r.minTransfer.toLocaleString("en-US")} crystals.`);
  let to;
  if (channel === "agent") {
    to = await agentOf(userId);
    if (!to) throw new CrystalError("You don't have a host agent.");
  } else {
    const id = oid(toUserId);
    to = id && (await superSellers()).find((s) => String(s._id) === String(id));
    if (!to) throw new CrystalError("Choose a super coins seller.");
  }
  if (String(to._id) === String(userId)) throw new CrystalError("You cannot withdraw to yourself.");
  const me = await User.findById(userId).select(userCols).lean();
  const label = channel === "agent" ? "host agent" : "super coins seller";
  const out = await debit({ userId, crystals: n, type: "transfer_out", requestId, channel, otherUserId: to._id, note: `Withdraw with ${label} ${to.name} (${to.specialId || to.uniqueId})` });
  if (out.duplicate) return { duplicate: true };
  await credit({ userId: to._id, crystals: n, type: "transfer_in", requestId: `${requestId}:in`, channel, otherUserId: userId, note: `From ${me?.name || ""} (${me?.specialId || me?.uniqueId || ""})` });
  return { duplicate: false, crystals: out.crystals, to, usd: usdOf(n, r.crystalsPerDollar) };
};

/** Official Withdraw: the crystals are held until the admin pays or declines */
const withdraw = async ({ userId, crystals, paymentMethodId, paymentDetails, requestId }) => {
  if (!validRequestId(requestId)) throw new CrystalError("requestId is required.");
  const n = amountOf(crystals);
  const r = await rates();
  if (n < r.minWithdraw) throw new CrystalError(`Minimum is ${r.minWithdraw.toLocaleString("en-US")} crystals.`);
  const method = oid(paymentMethodId) && (await PaymentMethod.findOne({ _id: paymentMethodId, isActive: true }).lean());
  if (!method) throw new CrystalError("Choose a payment method.");
  const details = {};
  const given = paymentDetails && typeof paymentDetails === "object" ? paymentDetails : {};
  for (const field of method.details || []) {
    const key = clean(field, 60);
    const value = clean(given[key], 200);
    if (!value) throw new CrystalError(`Enter ${key}.`);
    details[key] = value;
  }
  if (await CrystalWithdraw.exists({ userId, status: "pending" })) throw new CrystalError("You already have a withdrawal under review.");
  const out = await debit({ userId, crystals: n, type: "withdraw", requestId, note: `Official withdraw via ${method.name}` });
  if (out.duplicate) return { duplicate: true };
  const isSeller = Boolean(await User.exists({ _id: userId, displayRoles: { $in: SELLER_ROLES } }));
  const req = await CrystalWithdraw.create({ userId, crystals: n, usd: usdOf(n, r.crystalsPerDollar), paymentMethod: method.name, paymentDetails: details, isSeller });
  return { duplicate: false, crystals: out.crystals, request: req.toObject() };
};

const logs = async (userId, { page = 1, limit = 30 } = {}) => {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(50, Math.max(1, parseInt(limit, 10) || 30));
  const list = await CrystalLog.find({ userId }).sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).lean();
  const others = await User.find({ _id: { $in: list.map((x) => x.otherUserId).filter(Boolean) } }).select(userCols).lean();
  const byId = new Map(others.map((u) => [String(u._id), u]));
  return list.map((x) => ({ _id: x._id, type: x.type, crystals: x.crystals, balance: x.balance, coins: x.coins, channel: x.channel, note: x.note, other: byId.get(String(x.otherUserId)) || null, createdAt: x.createdAt }));
};

const myWithdraws = (userId) => CrystalWithdraw.find({ userId }).sort({ createdAt: -1 }).limit(30).lean();

// ───────── Admin ─────────

const findUser = async (dreamId) => {
  const id = clean(dreamId, 30);
  if (!id) throw new CrystalError("Enter a Dream ID.");
  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select(`${userCols} crystals`).lean();
  if (!user) throw new CrystalError("No user with this Dream ID.");
  return user;
};

const pageOf = (page, limit) => {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  return { skip: (p - 1) * l, limit: l };
};

const withdrawList = async ({ status = "", q = "", page = 1, limit = 50 } = {}) => {
  const filter = {};
  if (["pending", "paid", "declined"].includes(status)) filter.status = status;
  if (clean(q, 30)) filter.userId = (await findUser(q).catch(() => ({ _id: null })))._id;
  const { skip, limit: l } = pageOf(page, limit);
  const [total, list, counts] = await Promise.all([
    CrystalWithdraw.countDocuments(filter),
    CrystalWithdraw.find(filter).sort({ createdAt: -1 }).skip(skip).limit(l).lean(),
    CrystalWithdraw.aggregate([{ $group: { _id: "$status", n: { $sum: 1 }, usd: { $sum: "$usd" } } }]),
  ]);
  const users = await User.find({ _id: { $in: list.map((x) => x.userId) } }).select(`${userCols} crystals`).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return { total, counts: Object.fromEntries(counts.map((c) => [c._id, { n: c.n, usd: Math.round(c.usd * 100) / 100 }])), requests: list.map((x) => ({ ...x, user: byId.get(String(x.userId)) || null })) };
};

/** pay (mark as paid) or decline (crystals go back) a pending Official Withdraw */
const handleWithdraw = async ({ id, action, reason = "", by = "" }) => {
  if (!oid(id)) throw new CrystalError("Invalid request.");
  if (!["pay", "decline"].includes(action)) throw new CrystalError("Choose pay or decline.");
  const why = clean(reason, 200);
  if (action === "decline" && !why) throw new CrystalError("Enter the reason.");
  const req = await CrystalWithdraw.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { status: action === "pay" ? "paid" : "declined", reason: why, handledBy: by, handledAt: new Date() } },
    { new: true },
  ).lean();
  if (!req) throw new CrystalError("This request was already handled.");
  if (action === "decline") await credit({ userId: req.userId, crystals: req.crystals, type: "withdraw_refund", requestId: `withdraw-refund:${req._id}`, note: `Withdraw declined: ${why}` });
  return req;
};

/** admin adds or takes a user's crystals */
const adjust = async ({ dreamId, mode, crystals, note = "", by = "" }) => {
  const user = await findUser(dreamId);
  const n = amountOf(crystals);
  const text = clean(note, 120) || `By admin ${by}`.trim();
  const requestId = `admin:${new mongoose.Types.ObjectId()}`;
  if (mode === "add") await credit({ userId: user._id, crystals: n, type: "admin", requestId, note: text });
  else if (mode === "subtract") await debit({ userId: user._id, crystals: n, type: "admin", requestId, note: text }).catch((e) => {
    throw new CrystalError(e instanceof CrystalError ? `${user.name} has only ${(user.crystals || 0).toLocaleString("en-US")} crystals.` : e.message);
  });
  else throw new CrystalError("Choose add or take.");
  return User.findById(user._id).select(`${userCols} crystals`).lean();
};

const adminLogs = async ({ q = "", type = "", page = 1, limit = 50 } = {}) => {
  const filter = {};
  if (CrystalLog.CRYSTAL_LOG_TYPES.includes(type)) filter.type = type;
  if (clean(q, 30)) filter.userId = (await findUser(q).catch(() => ({ _id: null })))._id;
  const { skip, limit: l } = pageOf(page, limit);
  const [total, list] = await Promise.all([CrystalLog.countDocuments(filter), CrystalLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(l).lean()]);
  const users = await User.find({ _id: { $in: list.flatMap((x) => [x.userId, x.otherUserId]).filter(Boolean) } }).select(userCols).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return { total, logs: list.map((x) => ({ ...x, user: byId.get(String(x.userId)) || null, other: byId.get(String(x.otherUserId)) || null })) };
};

// ───────── Seller Withdraw (admin) ─────────

const IST = 5.5 * 3600 * 1000;
/** start of the current IST month as a UTC instant */
const monthStart = () => new Date(Date.parse(`${new Date(Date.now() + IST).toISOString().slice(0, 7)}-01T00:00:00Z`) - IST);
const sellerUsers = () => User.find({ displayRoles: { $in: SELLER_ROLES } }).select(`${userCols} crystals displayRoles isBlock`).lean();
const dayStart = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? new Date(Date.parse(`${String(v).slice(0, 10)}T00:00:00Z`) - IST) : null);
/** IST days from / to (both included) */
const range = (from, to) => {
  const a = dayStart(from);
  const b = dayStart(to);
  return a || b ? { createdAt: { ...(a ? { $gte: a } : {}), ...(b ? { $lt: new Date(b.getTime() + 24 * 3600 * 1000) } : {}) } } : {};
};
const cents = (n) => Math.round((n || 0) * 100) / 100;

/**
 * Seller Withdraw: every coin seller with the crystals they hold (received from hosts who withdrew with them), what they
 * received this month / in total, what was paid to them, and their pending Official Withdraw request.
 */
const sellerOverview = async ({ q = "", page = 1, limit = 50 } = {}) => {
  const term = clean(q, 40).toLowerCase();
  const users = await sellerUsers();
  const r = await rates();
  const ids = users.map((u) => u._id);
  const [licences, received, paid, pending, paidMonth] = await Promise.all([
    CoinSeller.find({ userId: { $in: ids } }).select("userId name whatsapp isActive").lean(),
    CrystalLog.aggregate([
      { $match: { userId: { $in: ids }, type: "transfer_in", channel: "seller" } },
      { $group: { _id: "$userId", total: { $sum: "$crystals" }, month: { $sum: { $cond: [{ $gte: ["$createdAt", monthStart()] }, "$crystals", 0] } }, hosts: { $addToSet: "$otherUserId" } } },
    ]),
    CrystalWithdraw.aggregate([{ $match: { userId: { $in: ids }, status: "paid" } }, { $group: { _id: "$userId", crystals: { $sum: "$crystals" }, usd: { $sum: "$usd" }, last: { $max: "$handledAt" } } }]),
    CrystalWithdraw.find({ userId: { $in: ids }, status: "pending" }).select("_id userId crystals usd paymentMethod paymentDetails createdAt").lean(),
    CrystalWithdraw.aggregate([{ $match: { userId: { $in: ids }, status: "paid", handledAt: { $gte: monthStart() } } }, { $group: { _id: null, usd: { $sum: "$usd" } } }]),
  ]);
  const by = (list, key = "_id") => new Map(list.map((x) => [String(x[key]), x]));
  const lic = by(licences, "userId");
  const rec = by(received);
  const pay = by(paid);
  const pend = by(pending, "userId");
  let rows = users.map((u) => {
    const k = String(u._id);
    return {
      user: { _id: u._id, name: u.name, image: u.image, uniqueId: u.uniqueId, specialId: u.specialId, isBlock: u.isBlock },
      sellerName: lic.get(k)?.name || "",
      whatsapp: lic.get(k)?.whatsapp || "",
      type: (u.displayRoles || []).includes("super_coin_seller") ? "super" : "normal",
      isActive: lic.get(k)?.isActive !== false,
      crystals: u.crystals || 0,
      usd: usdOf(u.crystals || 0, r.crystalsPerDollar),
      receivedTotal: rec.get(k)?.total || 0,
      receivedMonth: rec.get(k)?.month || 0,
      hosts: (rec.get(k)?.hosts || []).length,
      paidCrystals: pay.get(k)?.crystals || 0,
      paidUsd: cents(pay.get(k)?.usd),
      lastPaidAt: pay.get(k)?.last || null,
      pending: pend.get(k) || null,
    };
  });
  const held = rows.reduce((t, x) => t + x.crystals, 0);
  if (term) rows = rows.filter((x) => [x.user.name, x.user.uniqueId, x.user.specialId, x.sellerName].some((v) => String(v || "").toLowerCase().includes(term)));
  //pending requests first, then the most crystals
  rows.sort((a, b) => Number(Boolean(b.pending)) - Number(Boolean(a.pending)) || b.crystals - a.crystals);
  const { skip, limit: l } = pageOf(page, limit);
  return {
    crystalsPerDollar: r.crystalsPerDollar,
    summary: {
      sellers: users.length,
      crystals: held,
      usd: usdOf(held, r.crystalsPerDollar),
      pending: pending.length,
      pendingUsd: cents(pending.reduce((t, x) => t + x.usd, 0)),
      paidMonthUsd: cents(paidMonth[0]?.usd),
    },
    total: rows.length,
    sellers: rows.slice(skip, skip + l),
  };
};

/** admin pays a seller for their crystals: the crystals are taken and the payment is recorded as paid */
const sellerPay = async ({ userId, crystals, method, reference = "", note = "", by = "" }) => {
  const id = oid(userId);
  const seller = id && (await User.findOne({ _id: id, displayRoles: { $in: SELLER_ROLES } }).select(`${userCols} crystals`).lean());
  if (!seller) throw new CrystalError("Choose a coin seller.");
  const n = amountOf(crystals);
  if (n > (seller.crystals || 0)) throw new CrystalError(`${seller.name} has only ${(seller.crystals || 0).toLocaleString("en-US")} crystals.`);
  const how = clean(method, 40);
  if (!how) throw new CrystalError("Enter how you paid (UPI, bank, cash).");
  const r = await rates();
  const docId = new mongoose.Types.ObjectId();
  const out = await debit({ userId: seller._id, crystals: n, type: "withdraw", requestId: `seller-withdraw:${docId}`, channel: "seller", note: `Seller withdraw paid by the official team via ${how}` });
  const doc = await CrystalWithdraw.create({
    _id: docId,
    userId: seller._id,
    crystals: n,
    usd: usdOf(n, r.crystalsPerDollar),
    paymentMethod: how,
    reference: clean(reference, 80),
    reason: clean(note, 200),
    status: "paid",
    source: "admin",
    isSeller: true,
    handledBy: by,
    handledAt: new Date(),
  });
  return { ...doc.toObject(), user: seller, crystalsLeft: out.crystals };
};

/** Seller Withdraw History: every withdraw of a seller (paid from the admin panel or requested in the app) */
const sellerHistory = async ({ q = "", status = "", source = "", from = "", to = "", page = 1, limit = 50 } = {}) => {
  const sellerIds = (await sellerUsers()).map((u) => u._id);
  const filter = { $or: [{ isSeller: true }, { userId: { $in: sellerIds } }], ...range(from, to) };
  if (["pending", "paid", "declined"].includes(status)) filter.status = status;
  if (source === "admin") filter.source = "admin";
  if (source === "app") filter.source = { $ne: "admin" };
  if (clean(q, 30)) filter.userId = (await findUser(q).catch(() => ({ _id: null })))._id;
  const { skip, limit: l } = pageOf(page, limit);
  const [total, list, sums] = await Promise.all([
    CrystalWithdraw.countDocuments(filter),
    CrystalWithdraw.find(filter).sort({ createdAt: -1 }).skip(skip).limit(l).lean(),
    CrystalWithdraw.aggregate([{ $match: filter }, { $group: { _id: "$status", n: { $sum: 1 }, crystals: { $sum: "$crystals" }, usd: { $sum: "$usd" } } }]),
  ]);
  const users = await User.find({ _id: { $in: list.map((x) => x.userId) } }).select(`${userCols} crystals`).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return {
    total,
    totals: Object.fromEntries(sums.map((x) => [x._id, { n: x.n, crystals: x.crystals, usd: cents(x.usd) }])),
    records: list.map((x) => ({ ...x, source: x.source || "app", user: byId.get(String(x.userId)) || null })),
  };
};

/** crystals sellers received from hosts (Withdraw With Super Coins Seller in the app) */
const sellerReceived = async ({ q = "", from = "", to = "", page = 1, limit = 50 } = {}) => {
  const filter = { type: "transfer_in", channel: "seller", ...range(from, to) };
  if (clean(q, 30)) filter.userId = (await findUser(q).catch(() => ({ _id: null })))._id;
  const { skip, limit: l } = pageOf(page, limit);
  const [total, list, sum, r] = await Promise.all([
    CrystalLog.countDocuments(filter),
    CrystalLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(l).lean(),
    CrystalLog.aggregate([{ $match: filter }, { $group: { _id: null, crystals: { $sum: "$crystals" } } }]),
    rates(),
  ]);
  const users = await User.find({ _id: { $in: list.flatMap((x) => [x.userId, x.otherUserId]).filter(Boolean) } }).select(userCols).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const crystalsSum = sum[0]?.crystals || 0;
  return {
    total,
    crystals: crystalsSum,
    usd: usdOf(crystalsSum, r.crystalsPerDollar),
    records: list.map((x) => ({ _id: x._id, crystals: x.crystals, usd: usdOf(x.crystals, r.crystalsPerDollar), seller: byId.get(String(x.userId)) || null, host: byId.get(String(x.otherUserId)) || null, createdAt: x.createdAt })),
  };
};

module.exports = {
  CrystalError,
  sellerOverview,
  sellerPay,
  sellerHistory,
  sellerReceived,
  credit,
  debit,
  rates,
  agentOf,
  superSellers,
  wallet,
  recharge,
  transfer,
  withdraw,
  logs,
  myWithdraws,
  findUser,
  withdrawList,
  handleWithdraw,
  adjust,
  adminLogs,
};
