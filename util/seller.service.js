//Coin sellers ("Replace Exchange"): a coin seller sends coins to a customer's account by ID.
//Sellers pay from their own balance or from their reseller stock (User.tradeCoins, loaded by the admin
//when the licence is issued or topped up). Every transfer is idempotent on (seller, requestId) and never overdraws.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const UserRole = require("../models/userRole.model");
const CoinSeller = require("../models/coinSeller.model");
const History = require("../models/history.model");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");
const coin = require("./coin.service");
const { notify } = require("./push.service");
const { HISTORY_TYPE } = require("../types/constant");

class SellerError extends Error {}

const MAX_TRANSFER = 10000000;
const FIELDS = "_id name image uniqueId specialId";

const roleOf = (user) => (user?.displayRoles || []).includes("super_coin_seller") ? "super" : (user?.displayRoles || []).includes("coin_seller") ? "normal" : null;

const info = async (userId) => {
  const [me, licence] = await Promise.all([
    User.findById(userId).select("_id coin tradeCoins displayRoles").lean(),
    CoinSeller.findOne({ userId }).select("name parentAgency discountRate commissionRate isActive").lean(),
  ]);
  if (!me) throw new SellerError("User not found.");
  const role = licence && !licence.isActive ? null : roleOf(me);
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const today = role
    ? await History.aggregate([
        { $match: { type: HISTORY_TYPE.SELLER_TRANSFER_OUT, userId: me._id, createdAt: { $gte: since } } },
        { $group: { _id: null, coins: { $sum: "$userCoin" }, count: { $sum: 1 } } },
      ])
    : [];
  return {
    role,
    isSeller: Boolean(role),
    isSuper: role === "super",
    //the stock account is shown to super sellers and to anyone the admin gave stock
    hasStock: role === "super" || (me.tradeCoins || 0) > 0,
    licence: licence ? { name: licence.name, parentAgency: licence.parentAgency, discountRate: licence.discountRate, commissionRate: licence.commissionRate } : null,
    coin: me.coin || 0,
    tradeCoins: me.tradeCoins || 0,
    last24h: { coins: today[0]?.coins || 0, transfers: today[0]?.count || 0 } };
};

/** Seller sends `amount` coins from their Trade Account to the account with `targetId` (normal or special ID). */
const transfer = async ({ userId, targetId, amount, requestId, note = "" }) => {
  //sellers sell only from the Trade Account the admin loads, never from their own wallet
  const source = "trade";
  const coins = Math.floor(Number(amount));
  if (!Number.isFinite(coins) || coins < 1 || coins > MAX_TRANSFER) throw new SellerError("Enter a valid quantity.");
  if (!coin.validRequestId(requestId)) throw new SellerError("requestId is required.");
  const id = String(targetId || "").trim();
  if (!id) throw new SellerError("Enter the account ID.");

  const seller = await User.findById(userId).select("_id name displayRoles isBlock").lean();
  const role = roleOf(seller);
  if (!seller || seller.isBlock || !role) throw new SellerError("Only coin sellers can do this.");
  if (await CoinSeller.exists({ userId, isActive: false })) throw new SellerError("Your seller licence is paused. Contact the admin.");
  const field = "tradeCoins";

  const target = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }], isBlock: false }).select("_id name").lean();
  if (!target) throw new SellerError("No account with this ID.");
  if (String(target._id) === String(userId)) throw new SellerError("You cannot send coins to yourself.");

  //1. claim the request (duplicate taps return the first result)
  let out;
  try {
    out = await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.SELLER_TRANSFER_OUT,
      userId,
      receiverUserId: target._id,
      userCoin: coins,
      paymentGateway: source,
      reason: String(note || "").slice(0, 200),
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }
  //2. conditional debit: never below zero
  const debit = await User.findOneAndUpdate({ _id: userId, [field]: { $gte: coins } }, { $inc: { [field]: -coins } }, { new: true, projection: { coin: 1, tradeCoins: 1 } }).lean();
  if (!debit) {
    await History.deleteOne({ _id: out._id });
    throw new SellerError("Not enough coins in your Trade Account.");
  }
  //3. credit the customer
  await User.updateOne({ _id: target._id }, { $inc: { coin: coins, rechargedCoins: coins } });
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: HISTORY_TYPE.SELLER_TRANSFER_IN,
    userId: target._id,
    receiverUserId: userId,
    userCoin: coins,
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  notify(target._id, { title: "💰 Coins received", body: `${seller.name || "A coin seller"} sent you ${coins} coins.`, type: "COINS" });
  return { duplicate: false, coins, target: { _id: target._id, name: target.name }, coin: debit.coin || 0, tradeCoins: debit.tradeCoins || 0 };
};

//sent (out) or received-from-sellers (in) records of the signed-in user
const records = async ({ userId, type = "out", start = 1, limit = 30 }) => {
  const t = type === "in" ? HISTORY_TYPE.SELLER_TRANSFER_IN : HISTORY_TYPE.SELLER_TRANSFER_OUT;
  const rows = await History.find({ type: t, userId })
    .sort({ createdAt: -1 })
    .skip((start - 1) * limit)
    .limit(limit)
    .select("userCoin receiverUserId paymentGateway reason createdAt")
    .populate("receiverUserId", FIELDS)
    .lean();
  return rows.map((r) => ({ _id: r._id, coins: r.userCoin, user: r.receiverUserId || null, source: r.paymentGateway || "", note: r.reason || "", createdAt: r.createdAt }));
};

/** Admin: add (positive) or remove (negative) trade coins of a super seller. */
const adjustTrade = async ({ userId, amount, note = "" }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SellerError("Invalid user.");
  const coins = Math.round(Number(amount));
  if (!Number.isFinite(coins) || coins === 0) throw new SellerError("Enter an amount.");
  const user = await User.findById(userId).select("_id displayRoles").lean();
  if (!user) throw new SellerError("User not found.");
  if (!roleOf(user)) throw new SellerError("This user is not a coin seller.");
  const updated = await User.findOneAndUpdate({ _id: userId, ...(coins < 0 ? { tradeCoins: { $gte: -coins } } : {}) }, { $inc: { tradeCoins: coins } }, { new: true, projection: { tradeCoins: 1 } }).lean();
  if (!updated) throw new SellerError("The stock account does not have that many coins.");
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: HISTORY_TYPE.SELLER_TRADE_ADMIN,
    userId,
    userCoin: coins,
    reason: String(note || "").slice(0, 200),
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  return { tradeCoins: updated.tradeCoins };
};

const sellers = async () =>
  User.find({ displayRoles: { $in: ["coin_seller", "super_coin_seller"] } })
    .sort({ tradeCoins: -1 })
    .limit(200)
    .select("_id name image uniqueId specialId coin tradeCoins displayRoles")
    .lean();

// ───────── admin: reseller licences ("Agent") ─────────

const ROLE_OF_TYPE = { normal: "coin_seller", super: "super_coin_seller" };
const pct = (v) => Math.min(100, Math.max(0, Math.round(Number(v) * 100) / 100 || 0));
const clean = (v, max) => String(v || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

const revokeSellerRoles = async (userId, roles, actor, ip) => {
  const roleSvc = require("./role.service");
  const grants = await UserRole.find({ userId, role: { $in: roles }, ...roleSvc.activeFilter() }).select("_id").lean();
  for (const g of grants) await roleSvc.revokeRole({ actor, grantId: g._id, ip });
};

const grantSellerRole = async (user, type, actor, ip) => {
  const roleSvc = require("./role.service");
  await roleSvc.grantRole({ actor, user, role: ROLE_OF_TYPE[type], note: "Coin reseller licence", ip });
  //one seller role at a time
  await revokeSellerRoles(user._id, [ROLE_OF_TYPE[type === "super" ? "normal" : "super"]], actor, ip);
};

const rowOf = (doc, user) => ({
  _id: doc?._id || null,
  user: user ? { _id: user._id, name: user.name, image: user.image, uniqueId: user.uniqueId, specialId: user.specialId || "" } : null,
  type: doc?.type || ((user?.displayRoles || []).includes("super_coin_seller") ? "super" : "normal"),
  name: doc?.name || "",
  parentAgency: doc?.parentAgency || "",
  whatsapp: doc?.whatsapp || "",
  discountRate: doc?.discountRate || 0,
  commissionRate: doc?.commissionRate || 0,
  isActive: doc ? doc.isActive : true,
  hasLicence: Boolean(doc),
  coin: user?.coin || 0,
  tradeCoins: user?.tradeCoins || 0,
  createdAt: doc?.createdAt || null,
});

const USER_COLS = "_id name image uniqueId specialId coin tradeCoins displayRoles";

/** Admin list: licensed resellers plus users who only hold a seller role (older grants). */
const adminList = async ({ search = "" } = {}) => {
  const q = clean(search, 20);
  const userFilter = q ? { $or: [{ uniqueId: q }, { specialId: q }] } : null;
  const userIds = userFilter ? (await User.find(userFilter).select("_id").lean()).map((u) => u._id) : null;
  const docs = await CoinSeller.find(userIds ? { userId: { $in: userIds } } : {}).sort({ createdAt: -1 }).lean();
  const roleUsers = await User.find({ ...(userIds ? { _id: { $in: userIds } } : {}), displayRoles: { $in: ["coin_seller", "super_coin_seller"] } }).select(USER_COLS).lean();
  const users = await User.find({ _id: { $in: docs.map((d) => d.userId) } }).select(USER_COLS).lean();
  const byId = new Map([...users, ...roleUsers].map((u) => [String(u._id), u]));
  const rows = docs.map((d) => rowOf(d, byId.get(String(d.userId))));
  const licensed = new Set(docs.map((d) => String(d.userId)));
  for (const u of roleUsers) if (!licensed.has(String(u._id))) rows.push(rowOf(null, u));
  return rows;
};

/** Issues a reseller licence to the account with this Dream ID (or special ID) and loads its stock. */
const register = async ({ actor, ip, uniqueId, type = "normal", name, parentAgency, whatsapp, discountRate, commissionRate, initialStock }) => {
  const id = clean(uniqueId, 20);
  if (!id) throw new SellerError("Enter the user's Dream ID.");
  if (!ROLE_OF_TYPE[type]) throw new SellerError("Choose the account type.");
  const stock = Math.round(Number(initialStock || 0));
  if (!Number.isFinite(stock) || stock < 0 || stock > 1000000000) throw new SellerError("Initial stock must be 0 to 1,000,000,000 coins.");
  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id name uniqueId image isBlock").lean();
  if (!user) throw new SellerError("No user with this Dream ID.");
  if (user.isBlock) throw new SellerError("This user is blocked.");
  let doc;
  try {
    doc = await CoinSeller.create({
      userId: user._id,
      type,
      name: clean(name, 60) || user.name || "",
      parentAgency: clean(parentAgency, 60),
      whatsapp: clean(whatsapp, 30),
      discountRate: pct(discountRate),
      commissionRate: pct(commissionRate),
      createdByType: actor?.type || "admin",
    });
  } catch (error) {
    if (error?.code === 11000) throw new SellerError("This user already has a seller licence. Edit it instead.");
    throw error;
  }
  try {
    await grantSellerRole(user, type, actor, ip);
    if (stock > 0) await adjustTrade({ userId: user._id, amount: stock, note: "Initial stock (licence issued)" });
  } catch (error) {
    //no half-made licences
    await CoinSeller.deleteOne({ _id: doc._id });
    await revokeSellerRoles(user._id, Object.values(ROLE_OF_TYPE), actor, ip).catch(() => {});
    throw error;
  }
  notify(user._id, { title: "🪙 You are now an official coin seller", body: stock > 0 ? `${stock} coins were added to your seller stock.` : "Open Coins Seller Management in your wallet.", type: "COINS" });
  return rowOf(doc.toObject(), await User.findById(user._id).select(USER_COLS).lean());
};

/** Edits a licence; type changes the role, isActive pauses (removes the role) or resumes selling. */
const updateLicence = async ({ actor, ip, id, fields = {} }) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new SellerError("Invalid licence.");
  const doc = await CoinSeller.findById(id);
  if (!doc) throw new SellerError("Licence not found.");
  const user = await User.findById(doc.userId).select("_id name uniqueId").lean();
  if (!user) throw new SellerError("User not found.");
  if (fields.name !== undefined) doc.name = clean(fields.name, 60);
  if (fields.parentAgency !== undefined) doc.parentAgency = clean(fields.parentAgency, 60);
  if (fields.whatsapp !== undefined) doc.whatsapp = clean(fields.whatsapp, 30);
  if (fields.discountRate !== undefined) doc.discountRate = pct(fields.discountRate);
  if (fields.commissionRate !== undefined) doc.commissionRate = pct(fields.commissionRate);
  if (fields.type !== undefined) {
    if (!ROLE_OF_TYPE[fields.type]) throw new SellerError("Choose the account type.");
    doc.type = fields.type;
  }
  if (fields.isActive !== undefined) doc.isActive = fields.isActive === true || fields.isActive === "true";
  await doc.save();
  if (doc.isActive) await grantSellerRole(user, doc.type, actor, ip);
  else await revokeSellerRoles(user._id, Object.values(ROLE_OF_TYPE), actor, ip);
  return rowOf(doc.toObject(), await User.findById(user._id).select(USER_COLS).lean());
};

module.exports = { SellerError, roleOf, info, transfer, records, adjustTrade, sellers, adminList, register, updateLicence };
