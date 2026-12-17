//Coin sellers ("Replace Exchange"): a coin seller sends coins to a customer's account by ID.
//A seller has two accounts, both separate from their personal wallet: "Balance" (User.sellerCoins: admin top-ups
//and Recharge Online) and "Trade Account" (User.tradeCoins: admin stock). The admin switches each on or off per
//seller; the app shows an account only when it is on and holds coins. Transfers are idempotent and never overdraw.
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

const ACCOUNTS = { balance: { field: "sellerCoins", label: "Balance" }, trade: { field: "tradeCoins", label: "Trade Account" } };

//which accounts a seller has: a Supplier (normal) only the Balance, a Super supplier also the Trade Account;
//the admin switches can turn either off. Sellers without a licence row go by their role.
const enabledOf = (licence, user) => ({
  balance: licence ? licence.balanceEnabled !== false : true,
  trade: (licence?.type || roleOf(user)) === "super" && (licence ? licence.tradeEnabled !== false : true),
});

//what the seller can sell in total: the coins of every account the admin left switched on
const totalOf = (user, licence) => Object.entries(ACCOUNTS).reduce((sum, [key, a]) => sum + (enabledOf(licence, user)[key] ? user?.[a.field] || 0 : 0), 0);

const roleOf = (user) => (user?.displayRoles || []).includes("super_coin_seller") ? "super" : (user?.displayRoles || []).includes("coin_seller") ? "normal" : null;

/**
 * The switched-on accounts the seller may spend from, the preferred one first. Balance and Trade Account are one pool:
 * a sale or a move to the wallet takes from the preferred account and the rest from the other one.
 */
const poolOf = (licence, user, prefer) => {
  const on = enabledOf(licence, user);
  const keys = Object.keys(ACCOUNTS).filter((k) => on[k]);
  if (!keys.length) throw new SellerError("Your seller accounts are turned off. Contact the admin.");
  return ACCOUNTS[prefer] && on[prefer] ? [prefer, ...keys.filter((k) => k !== prefer)] : keys;
};

const poolLabel = (keys) => keys.map((k) => ACCOUNTS[k].label).join(" + ");

/**
 * Takes `coins` from the pool in one atomic update (never below zero): the first account as far as it goes, the rest from
 * the next. extra is added on top (e.g. { coin: n } for the own wallet). Returns null when the pool is short, else what was
 * taken from each account and the balances after.
 */
const takeFromPool = async ({ userId, keys, coins, extra = {} }) => {
  const val = (k) => ({ $ifNull: [`$${ACCOUNTS[k].field}`, 0] });
  const total = keys.length === 1 ? val(keys[0]) : { $add: keys.map(val) };
  const set = {};
  //how much each account gives: min(what it has, what is still needed after the accounts before it)
  keys.forEach((k, i) => {
    const before = i === 0 ? 0 : { $add: keys.slice(0, i).map(val) };
    const left = i === 0 ? coins : { $max: [0, { $subtract: [coins, before] }] };
    set[`_take_${k}`] = { $min: [val(k), left] };
  });
  const apply = Object.fromEntries(keys.map((k) => [ACCOUNTS[k].field, { $subtract: [val(k), `$_take_${k}`] }]));
  for (const [field, n] of Object.entries(extra)) apply[field] = { $add: [apply[field] || { $ifNull: ["$" + field, 0] }, n] };
  const before = await User.findOneAndUpdate(
    { _id: userId, $expr: { $gte: [total, coins] } },
    [{ $set: set }, { $set: apply }, { $unset: keys.map((k) => `_take_${k}`) }],
    { new: false, projection: { sellerCoins: 1, tradeCoins: 1, coin: 1 } },
  ).lean();
  if (!before) return null;
  let need = coins;
  const taken = {};
  for (const k of keys) {
    taken[k] = Math.min(before[ACCOUNTS[k].field] || 0, need);
    need -= taken[k];
  }
  const after = { sellerCoins: before.sellerCoins || 0, tradeCoins: before.tradeCoins || 0, coin: (before.coin || 0) + (extra.coin || 0) };
  for (const k of keys) after[ACCOUNTS[k].field] -= taken[k];
  after.sellerCoins += extra.sellerCoins || 0;
  return { taken, ...after };
};

/** where the coins came from, for the records: balance, trade or both */
const sourceOf = (taken) => {
  const used = Object.keys(taken).filter((k) => taken[k] > 0);
  return used.length > 1 ? "both" : used[0] || "";
};

const info = async (userId) => {
  const [me, licence] = await Promise.all([
    User.findById(userId).select("_id tradeCoins sellerCoins displayRoles").lean(),
    CoinSeller.findOne({ userId }).select("name type parentAgency whatsapp discountRate commissionRate isActive balanceEnabled tradeEnabled").lean(),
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
    licence: licence ? { name: licence.name, parentAgency: licence.parentAgency, discountRate: licence.discountRate, commissionRate: licence.commissionRate } : null,
    whatsapp: licence?.whatsapp || "",
    sellerCoins: me.sellerCoins || 0,
    tradeCoins: me.tradeCoins || 0,
    balanceEnabled: enabledOf(licence, me).balance,
    tradeEnabled: enabledOf(licence, me).trade,
    //Balance + Trade Account together (only the switched-on ones)
    totalCoins: totalOf(me, licence),
    //accounts the app shows, even at 0 coins: Balance for every seller, Trade Account for super suppliers (unless switched off)
    sources: Object.entries(ACCOUNTS)
      .filter(([key]) => enabledOf(licence, me)[key])
      .map(([key, a]) => ({ key, label: a.label, coins: me[a.field] || 0 })),
    canRecharge: enabledOf(licence, me).balance,
    last24h: { coins: today[0]?.coins || 0, transfers: today[0]?.count || 0 } };
};

/**
 * Seller sends `amount` coins from their Balance or Trade Account (never the wallet) to the account with `targetId`:
 * - their own ID: the coins go to their own wallet (gold coins), like Move to wallet;
 * - another coin seller: that seller's Balance (stock to sell on);
 * - any other user: that user's wallet (gold coins), counted as a recharge.
 */
const transfer = async ({ userId, targetId, amount, source = "trade", requestId, note = "" }) => {
  if (!ACCOUNTS[source]) throw new SellerError("Choose Balance or Trade Account.");
  const coins = Math.floor(Number(amount));
  if (!Number.isFinite(coins) || coins < 1 || coins > MAX_TRANSFER) throw new SellerError("Enter a valid quantity.");
  if (!coin.validRequestId(requestId)) throw new SellerError("requestId is required.");
  const id = String(targetId || "").trim();
  if (!id) throw new SellerError("Enter the account ID.");

  const seller = await User.findById(userId).select("_id name displayRoles isBlock").lean();
  const role = roleOf(seller);
  if (!seller || seller.isBlock || !role) throw new SellerError("Only coin sellers can do this.");
  const licence = await CoinSeller.findOne({ userId }).select("type isActive balanceEnabled tradeEnabled").lean();
  if (licence && !licence.isActive) throw new SellerError("Your seller licence is paused. Contact the admin.");
  const keys = poolOf(licence, seller, source);

  const target = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }], isBlock: false }).select("_id name displayRoles").lean();
  if (!target) throw new SellerError("No account with this ID.");
  //own ID: Balance / Trade Account to my wallet (gold coins); the same request ID keeps it once
  if (String(target._id) === String(userId)) {
    const r = await toWallet({ userId, amount: coins, source, requestId });
    return r.duplicate ? r : { ...r, self: true, to: "wallet", target: { _id: target._id, name: target.name } };
  }
  const toSeller = Boolean(roleOf(target)) && (await CoinSeller.findOne({ userId: target._id }).select("isActive").lean())?.isActive !== false;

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
  //2. conditional debit of Balance + Trade Account together: never below zero
  const debit = await takeFromPool({ userId, keys, coins });
  if (!debit) {
    await History.deleteOne({ _id: out._id });
    throw new SellerError(`Not enough coins in your ${poolLabel(keys)}.`);
  }
  const used = sourceOf(debit.taken);
  if (used !== source) await History.updateOne({ _id: out._id }, { $set: { paymentGateway: used } });
  //3. credit the customer: a coin seller's Balance, anyone else's wallet
  await User.updateOne({ _id: target._id }, { $inc: toSeller ? { sellerCoins: coins } : { coin: coins, rechargedCoins: coins } });
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: HISTORY_TYPE.SELLER_TRANSFER_IN,
    userId: target._id,
    receiverUserId: userId,
    userCoin: coins,
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  notify(target._id, { title: "💰 Coins received", body: `${seller.name || "A coin seller"} sent you ${coins} coins.`, type: "COINS" });
  return { duplicate: false, coins, source: used, taken: debit.taken, to: toSeller ? "seller_balance" : "wallet", target: { _id: target._id, name: target.name }, sellerCoins: debit.sellerCoins, tradeCoins: debit.tradeCoins };
};

/**
 * Seller moves `amount` coins from their Balance (or a super supplier from the Trade Account) to their own wallet.
 * Same guards as a sale: an active seller, the account switched on, never below zero, one requestId takes the coins once.
 * Not counted as a sale or a recharge.
 */
const toWallet = async ({ userId, amount, source = "balance", requestId }) => {
  if (!ACCOUNTS[source]) throw new SellerError("Choose Balance or Trade Account.");
  const coins = Math.floor(Number(amount));
  if (!Number.isFinite(coins) || coins < 1 || coins > MAX_TRANSFER) throw new SellerError("Enter a valid quantity.");
  if (!coin.validRequestId(requestId)) throw new SellerError("requestId is required.");

  const seller = await User.findById(userId).select("_id name displayRoles isBlock").lean();
  const role = roleOf(seller);
  if (!seller || seller.isBlock || !role) throw new SellerError("Only coin sellers can do this.");
  const licence = await CoinSeller.findOne({ userId }).select("type isActive balanceEnabled tradeEnabled").lean();
  if (licence && !licence.isActive) throw new SellerError("Your seller licence is paused. Contact the admin.");
  const keys = poolOf(licence, seller, source);

  //1. claim the request (duplicate taps return the first result)
  let row;
  try {
    row = await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.SELLER_SELF_TRANSFER,
      userId,
      receiverUserId: userId,
      userCoin: coins,
      paymentGateway: source,
      reason: "Seller account to my wallet",
      requestId,
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }
  //2. conditional debit of Balance + Trade Account, then 3. the wallet (one user document: all in one update)
  const after = await takeFromPool({ userId, keys, coins, extra: { coin: coins } });
  if (!after) {
    await History.deleteOne({ _id: row._id });
    throw new SellerError(`Not enough coins in your ${poolLabel(keys)}.`);
  }
  const used = sourceOf(after.taken);
  await History.updateOne({ _id: row._id }, { $set: { paymentGateway: used, reason: `${used === "both" ? "Balance + Trade Account" : ACCOUNTS[used]?.label || "Seller account"} to my wallet` } });
  return { duplicate: false, coins, source: used, taken: after.taken, coin: after.coin, sellerCoins: after.sellerCoins, tradeCoins: after.tradeCoins };
};

//sent (out), received-from-sellers (in), Balance top-ups (recharge: Recharge Online and admin) or moves to the own wallet (wallet)
const records = async ({ userId, type = "out", start = 1, limit = 30 }) => {
  const t =
    type === "in"
      ? HISTORY_TYPE.SELLER_TRANSFER_IN
      : type === "wallet"
        ? HISTORY_TYPE.SELLER_SELF_TRANSFER
        : type === "recharge"
        ? { $in: [HISTORY_TYPE.SELLER_RECHARGE, HISTORY_TYPE.SELLER_BALANCE_ADMIN, HISTORY_TYPE.SELLER_TRADE_ADMIN] }
        : HISTORY_TYPE.SELLER_TRANSFER_OUT;
  const rows = await History.find({ type: t, userId })
    .sort({ createdAt: -1 })
    .skip((start - 1) * limit)
    .limit(limit)
    .select("type userCoin receiverUserId paymentGateway reason price createdAt")
    .populate("receiverUserId", FIELDS)
    .lean();
  const kind = { [HISTORY_TYPE.SELLER_SELF_TRANSFER]: "To my wallet", [HISTORY_TYPE.SELLER_RECHARGE]: "Recharge Online", [HISTORY_TYPE.SELLER_BALANCE_ADMIN]: "Balance (admin)", [HISTORY_TYPE.SELLER_TRADE_ADMIN]: "Trade Account (admin)" };
  return rows.map((r) => ({
    _id: r._id,
    coins: r.userCoin,
    user: r.receiverUserId || null,
    source: r.paymentGateway || "",
    kind: kind[r.type] || "",
    note: r.reason || "",
    price: r.price || 0,
    createdAt: r.createdAt,
  }));
};

/** Admin: add (positive) or remove (negative) coins of a seller's Balance or Trade Account. */
const adjustAccount = async ({ userId, amount, account = "trade", note = "" }) => {
  if (!ACCOUNTS[account]) throw new SellerError("Choose Balance or Trade Account.");
  const field = ACCOUNTS[account].field;
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SellerError("Invalid user.");
  const coins = Math.round(Number(amount));
  if (!Number.isFinite(coins) || coins === 0) throw new SellerError("Enter an amount.");
  const user = await User.findById(userId).select("_id displayRoles").lean();
  if (!user) throw new SellerError("User not found.");
  if (!roleOf(user)) throw new SellerError("This user is not a coin seller.");
  const updated = await User.findOneAndUpdate({ _id: userId, ...(coins < 0 ? { [field]: { $gte: -coins } } : {}) }, { $inc: { [field]: coins } }, { new: true, projection: { tradeCoins: 1, sellerCoins: 1 } }).lean();
  if (!updated) throw new SellerError(`The ${ACCOUNTS[account].label} does not have that many coins.`);
  await History.create({
    uniqueId: await generateHistoryUniqueId(),
    type: account === "balance" ? HISTORY_TYPE.SELLER_BALANCE_ADMIN : HISTORY_TYPE.SELLER_TRADE_ADMIN,
    userId,
    userCoin: coins,
    reason: String(note || "").slice(0, 200),
    date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  });
  if (coins > 0) notify(userId, { title: "🪙 Seller coins added", body: `${coins} coins were added to your ${ACCOUNTS[account].label}.`, type: "COINS" });
  return { tradeCoins: updated.tradeCoins || 0, sellerCoins: updated.sellerCoins || 0 };
};

const adjustTrade = (args) => adjustAccount({ ...args, account: "trade" });

/** Admin: sets a seller's Balance, Trade Account or both ("all") back to 0; each cleared amount is logged. */
const resetAccount = async ({ userId, account = "all", note = "" }) => {
  const keys = account === "all" ? Object.keys(ACCOUNTS) : ACCOUNTS[account] ? [account] : null;
  if (!keys) throw new SellerError("Choose Balance, Trade Account or both.");
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SellerError("Invalid user.");
  const [user, licence] = await Promise.all([User.findById(userId).select("_id displayRoles").lean(), CoinSeller.exists({ userId })]);
  if (!user) throw new SellerError("User not found.");
  if (!roleOf(user) && !licence) throw new SellerError("This user is not a coin seller.");
  //one atomic write; the returned old values are what got cleared
  const before = await User.findOneAndUpdate({ _id: userId }, { $set: Object.fromEntries(keys.map((k) => [ACCOUNTS[k].field, 0])) }, { new: false, projection: { tradeCoins: 1, sellerCoins: 1 } }).lean();
  const cleared = {};
  for (const k of keys) {
    const coins = before?.[ACCOUNTS[k].field] || 0;
    cleared[k] = coins;
    if (!coins) continue;
    await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: k === "balance" ? HISTORY_TYPE.SELLER_BALANCE_ADMIN : HISTORY_TYPE.SELLER_TRADE_ADMIN,
      userId,
      userCoin: -coins,
      reason: (String(note || "").trim() || "Reset by admin").slice(0, 200),
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  }
  const after = await User.findById(userId).select("tradeCoins sellerCoins").lean();
  return { cleared, tradeCoins: after?.tradeCoins || 0, sellerCoins: after?.sellerCoins || 0 };
};

/** Seller: the WhatsApp number buyers see in the Coins Seller List. */
const setWhatsapp = async ({ userId, whatsapp }) => {
  const phone = clean(whatsapp, 30);
  if (phone && !/^\+?[0-9 \-]{7,20}$/.test(phone)) throw new SellerError("Enter a valid WhatsApp number, e.g. +923001234567.");
  const user = await User.findById(userId).select("_id name displayRoles").lean();
  const role = roleOf(user);
  if (!role) throw new SellerError("Only coin sellers can do this.");
  const licence = await CoinSeller.findOneAndUpdate(
    { userId: user._id },
    { $set: { whatsapp: phone }, $setOnInsert: { type: role, name: user.name || "", createdByType: "seller" } },
    { new: true, upsert: true },
  ).lean();
  if (!licence.isActive) throw new SellerError("Your seller licence is paused. Contact the admin.");
  return { whatsapp: licence.whatsapp };
};

/** Recharge Online: a paid coin plan goes to the seller's Balance (called after the payment, idempotent per requestId). */
const rechargeBalance = async ({ userId, coins, price = 0, paymentGateway = "", requestId = "" }) => {
  const amount = Math.round(Number(coins));
  if (!Number.isFinite(amount) || amount <= 0) throw new SellerError("Invalid coin plan.");
  const user = await User.findById(userId).select("_id displayRoles").lean();
  const licence = await CoinSeller.findOne({ userId }).select("isActive balanceEnabled").lean();
  if (!roleOf(user) || (licence && !licence.isActive)) throw new SellerError("Only active coin sellers can recharge the seller wallet.");
  if (!enabledOf(licence).balance) throw new SellerError("Your seller Balance is turned off. Contact the admin.");
  try {
    await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.SELLER_RECHARGE,
      userId,
      userCoin: amount,
      price,
      paymentGateway: String(paymentGateway || "").slice(0, 40),
      ...(requestId ? { requestId: String(requestId).slice(0, 64) } : {}),
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  } catch (error) {
    if (error?.code === 11000 && error?.keyPattern?.requestId) return { duplicate: true };
    throw error;
  }
  const updated = await User.findByIdAndUpdate(userId, { $inc: { sellerCoins: amount } }, { new: true, projection: { sellerCoins: 1 } }).lean();
  notify(userId, { title: "🪙 Seller wallet recharged", body: `${amount} coins were added to your seller Balance.`, type: "COINS" });
  return { duplicate: false, coins: amount, sellerCoins: updated?.sellerCoins || 0 };
};

const sellers = async () =>
  User.find({ displayRoles: { $in: ["coin_seller", "super_coin_seller"] } })
    .sort({ tradeCoins: -1 })
    .limit(200)
    .select("_id name image uniqueId specialId coin tradeCoins sellerCoins displayRoles")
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
  listed: doc ? doc.listed !== false : true,
  hasLicence: Boolean(doc),
  balanceEnabled: doc ? doc.balanceEnabled !== false : true,
  tradeEnabled: doc ? doc.tradeEnabled !== false : true,
  sellerCoins: user?.sellerCoins || 0,
  tradeCoins: user?.tradeCoins || 0,
  totalCoins: totalOf(user, doc),
  createdAt: doc?.createdAt || null,
});

const USER_COLS = "_id name image uniqueId specialId tradeCoins sellerCoins displayRoles";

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
const register = async ({ actor, ip, uniqueId, type = "normal", name, parentAgency, whatsapp, discountRate, commissionRate, initialStock, initialBalance }) => {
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
    const balance = Math.round(Number(initialBalance || 0));
    if (Number.isFinite(balance) && balance > 0) await adjustAccount({ userId: user._id, amount: balance, account: "balance", note: "Initial balance (licence issued)" });
  } catch (error) {
    //no half-made licences
    await CoinSeller.deleteOne({ _id: doc._id });
    await revokeSellerRoles(user._id, Object.values(ROLE_OF_TYPE), actor, ip).catch(() => {});
    throw error;
  }
  notify(user._id, { title: "🪙 You are now an official coin seller", body: stock > 0 ? `${stock} coins were added to your seller stock.` : "Open Coins Seller Management in your wallet.", type: "COINS" });
  return rowOf(doc.toObject(), await User.findById(user._id).select(USER_COLS).lean());
};

/** Edits a licence; type changes the role, isActive pauses (removes the role) or resumes selling.
 *  Sellers that only hold the role (no licence row yet) are addressed by `userId`; their licence is created. */
const updateLicence = async ({ actor, ip, id, userId, fields = {} }) => {
  let doc;
  if (id) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new SellerError("Invalid licence.");
    doc = await CoinSeller.findById(id);
  } else if (userId && mongoose.Types.ObjectId.isValid(userId)) {
    doc = await CoinSeller.findOne({ userId });
    if (!doc) {
      const holder = await User.findById(userId).select("_id name displayRoles").lean();
      if (!roleOf(holder)) throw new SellerError("This user is not a coin seller.");
      doc = new CoinSeller({ userId: holder._id, type: roleOf(holder), name: holder.name || "", createdByType: actor?.type || "admin" });
    }
  }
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
  if (fields.balanceEnabled !== undefined) doc.balanceEnabled = fields.balanceEnabled === true || fields.balanceEnabled === "true";
  if (fields.tradeEnabled !== undefined) doc.tradeEnabled = fields.tradeEnabled === true || fields.tradeEnabled === "true";
  if (fields.listed !== undefined) doc.listed = fields.listed === true || fields.listed === "true";
  await doc.save();
  if (doc.isActive) await grantSellerRole(user, doc.type, actor, ip);
  else await revokeSellerRoles(user._id, Object.values(ROLE_OF_TYPE), actor, ip);
  return rowOf(doc.toObject(), await User.findById(user._id).select(USER_COLS).lean());
};

/** Deletes a seller: remaining Balance / Trade coins are cleared (logged), the seller roles and the licence removed. */
const removeSeller = async ({ actor, ip, userId, note = "" }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new SellerError("Invalid user.");
  const [user, licence] = await Promise.all([User.findById(userId).select("_id displayRoles").lean(), CoinSeller.findOne({ userId }).lean()]);
  if (!user) throw new SellerError("User not found.");
  if (!roleOf(user) && !licence) throw new SellerError("This user is not a coin seller.");
  const { cleared } = await resetAccount({ userId, account: "all", note: (String(note || "").trim() || "Seller deleted by admin").slice(0, 200) });
  await revokeSellerRoles(user._id, Object.values(ROLE_OF_TYPE), actor, ip);
  if (licence) await CoinSeller.deleteOne({ _id: licence._id });
  return { userId: user._id, cleared };
};

module.exports = { SellerError, roleOf, totalOf, info, transfer, toWallet, records, adjustTrade, adjustAccount, resetAccount, setWhatsapp, rechargeBalance, sellers, adminList, register, updateLicence, removeSeller };
