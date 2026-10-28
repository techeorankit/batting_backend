//Salary User (admin): add or take a user's coins, diamonds and crystals, with a record of every change.
//Coins also land in the user's coin history (admin add / deduct); crystals in the crystal records; nothing goes below zero.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const History = require("../models/history.model");
const AdminWalletLog = require("../models/adminWalletLog.model");
const crystal = require("./crystal.service");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");
const { HISTORY_TYPE } = require("../types/constant");

class WalletAdminError extends Error {}

const CURRENCIES = { coin: "coin", diamond: "diamonds", crystal: "crystals" };
const LABEL = { coin: "coins", diamond: "diamonds", crystal: "crystals" };
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const userCols = "_id name image uniqueId specialId isBlock coin diamonds crystals";
const fmt = (n) => Number(n || 0).toLocaleString("en-US");

const findUser = async (dreamId) => {
  const id = clean(dreamId, 30);
  if (!id) throw new WalletAdminError("Enter a Dream ID.");
  const isObj = mongoose.Types.ObjectId.isValid(id) && id.length === 24;
  const user = await User.findOne(isObj ? { _id: id } : { $or: [{ uniqueId: id }, { specialId: id }] }).select(userCols).lean();
  if (!user) throw new WalletAdminError("No user with this Dream ID.");
  return user;
};

const now = () => new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" });

/** adds (mode add) or takes (mode subtract) one currency; returns the user with the new balances */
const adjust = async ({ dreamId, currency, mode, amount, note = "", by = "" }) => {
  if (!CURRENCIES[currency]) throw new WalletAdminError("Choose coins, diamonds or crystals.");
  if (!["add", "subtract"].includes(mode)) throw new WalletAdminError("Choose add or take.");
  const n = Math.floor(Number(amount));
  if (!Number.isFinite(n) || n <= 0 || n > 1e12) throw new WalletAdminError("Enter an amount from 1.");
  const user = await findUser(dreamId);
  const field = CURRENCIES[currency];
  const text = clean(note, 200);
  const before = user[field] || 0;

  if (currency === "crystal") {
    const requestId = `wallet-admin:${new mongoose.Types.ObjectId()}`;
    const reason = text || `By the official team (${by || "admin"})`;
    if (mode === "add") await crystal.credit({ userId: user._id, crystals: n, type: "admin", requestId, note: reason });
    else
      await crystal.debit({ userId: user._id, crystals: n, type: "admin", requestId, note: reason }).catch((e) => {
        throw e instanceof crystal.CrystalError ? new WalletAdminError(`${user.name} has only ${fmt(before)} crystals.`) : e;
      });
  } else {
    const updated =
      mode === "add"
        ? await User.findByIdAndUpdate(user._id, { $inc: { [field]: n } }, { new: true, projection: { [field]: 1 } }).lean()
        : await User.findOneAndUpdate({ _id: user._id, [field]: { $gte: n } }, { $inc: { [field]: -n } }, { new: true, projection: { [field]: 1 } }).lean();
    if (!updated) throw new WalletAdminError(`${user.name} has only ${fmt(before)} ${LABEL[currency]}.`);
    if (currency === "coin") {
      await History.create({
        uniqueId: await generateHistoryUniqueId(),
        type: mode === "add" ? HISTORY_TYPE.ADMIN_ADD_COIN : HISTORY_TYPE.ADMIN_DEDUCT_COIN,
        userId: user._id,
        userCoin: n,
        reason: text || (mode === "add" ? "Added by admin" : "Taken by admin"),
        date: now(),
      });
    }
  }

  const fresh = await User.findById(user._id).select(userCols).lean();
  const log = await AdminWalletLog.create({ userId: user._id, currency, mode, amount: n, before, after: fresh[field] || 0, note: text, by });
  return { user: fresh, log: log.toObject(), message: `${mode === "add" ? "Added" : "Took"} ${fmt(n)} ${LABEL[currency]} ${mode === "add" ? "to" : "from"} ${fresh.name}. Now ${fmt(fresh[field])}.` };
};

/** the record of changes, newest first, with the totals of the filter */
const logs = async ({ q = "", currency = "", mode = "", from = "", to = "", page = 1, limit = 50 } = {}) => {
  const filter = {};
  if (CURRENCIES[currency]) filter.currency = currency;
  if (["add", "subtract"].includes(mode)) filter.mode = mode;
  if (clean(q, 30)) filter.userId = (await findUser(q).catch(() => ({ _id: null })))._id;
  const IST = 5.5 * 3600 * 1000;
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(Date.parse(`${v}T00:00:00Z`) - IST) : null);
  const a = day(from);
  const b = day(to);
  if (a || b) filter.createdAt = { ...(a ? { $gte: a } : {}), ...(b ? { $lt: new Date(b.getTime() + 24 * 3600 * 1000) } : {}) };
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const [total, list, sums] = await Promise.all([
    AdminWalletLog.countDocuments(filter),
    AdminWalletLog.find(filter).sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).lean(),
    AdminWalletLog.aggregate([{ $match: filter }, { $group: { _id: { currency: "$currency", mode: "$mode" }, amount: { $sum: "$amount" }, n: { $sum: 1 } } }]),
  ]);
  const users = await User.find({ _id: { $in: list.map((x) => x.userId) } }).select("_id name image uniqueId specialId").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const totals = {};
  for (const s of sums) {
    totals[s._id.currency] = totals[s._id.currency] || { add: 0, subtract: 0 };
    totals[s._id.currency][s._id.mode] = s.amount;
  }
  return { total, totals, logs: list.map((x) => ({ ...x, user: byId.get(String(x.userId)) || null })) };
};

module.exports = { WalletAdminError, CURRENCIES, findUser, adjust, logs };
