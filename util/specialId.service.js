//Special ID (admin): the pretty IDs sold in the Mall (numbers like 8888 or names like KING), and giving one straight to a user.
//A special ID belongs to one person at a time and never copies anyone's normal ID. Users buy them with coins in the Mall.
const mongoose = require("mongoose");

const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const User = require("../models/user.model");
const store = require("./store.service");

class SpecialIdError extends Error {}

const DAY = 24 * 3600 * 1000;
const FOREVER_DAYS = 36500;
const ID_RE = /^[A-Za-z0-9]{3,16}$/;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) && String(v).length === 24 ? new mongoose.Types.ObjectId(String(v)) : null);
const exact = (name) => ({ $regex: `^${name}$`, $options: "i" });
const userCols = "_id name image uniqueId specialId";

/** "8888, KING 520520" and ranges "8888001-8888010" → the IDs */
const parseIds = (text) => {
  const out = [];
  for (const part of String(text || "").split(/[\s,;]+/).filter(Boolean)) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range && range[1].length === range[2].length) {
      const a = BigInt(range[1]);
      const b = BigInt(range[2]);
      if (b < a) throw new SpecialIdError(`Range ${part} goes backwards.`);
      if (b - a > 499n) throw new SpecialIdError(`Range ${part} has more than 500 IDs.`);
      for (let x = a; x <= b; x++) out.push(x.toString().padStart(range[1].length, "0"));
    } else out.push(part);
  }
  return [...new Set(out)];
};

/** why an ID cannot be used (or null) */
const blocked = async (name, exceptItemId = null) => {
  if (!ID_RE.test(name)) return "3–16 letters or numbers only";
  if (await StoreItem.exists({ category: "special_id", name: exact(name), ...(exceptItemId ? { _id: { $ne: exceptItemId } } : {}) })) return "already in the list";
  if (await User.exists({ $or: [{ uniqueId: name }, { specialId: exact(name) }] })) return "an account already uses it";
  return null;
};

/** who holds an item now */
const holders = async (itemIds) => {
  const rows = await Inventory.find({ itemId: { $in: itemIds }, expiresAt: { $gt: new Date() } }).populate("userId", userCols).lean();
  return new Map(rows.map((r) => [String(r.itemId), { user: r.userId, expiresAt: r.expiresAt, isEquipped: r.isEquipped, giftedBy: r.giftedBy }]));
};

const list = async ({ q = "", status = "", page = 1, limit = 50 } = {}) => {
  const filter = { category: "special_id" };
  const term = clean(q, 30);
  if (term) {
    const users = await User.find({ $or: [{ uniqueId: term }, { specialId: exact(term) }] }).select("_id").lean();
    const owned = users.length ? await Inventory.distinct("itemId", { userId: { $in: users.map((u) => u._id) }, category: "special_id", expiresAt: { $gt: new Date() } }) : [];
    filter.$or = [{ name: { $regex: term.replace(/[^A-Za-z0-9]/g, ""), $options: "i" } }, { _id: { $in: owned } }];
  }
  if (status === "hidden") filter.isActive = false;
  const ownedIds = await Inventory.distinct("itemId", { category: "special_id", expiresAt: { $gt: new Date() } });
  if (status === "owned") filter._id = { $in: ownedIds };
  if (status === "available") Object.assign(filter, { isActive: true, _id: { $nin: ownedIds } });
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const [total, items, counts] = await Promise.all([
    StoreItem.countDocuments(filter),
    StoreItem.find(filter).sort({ isFeatured: -1, sort: 1, price: -1, createdAt: -1 }).skip((p - 1) * l).limit(l).lean(),
    Promise.all([StoreItem.countDocuments({ category: "special_id" }), StoreItem.countDocuments({ category: "special_id", isActive: false })]),
  ]);
  const held = await holders(items.map((i) => i._id));
  return {
    total,
    counts: { all: counts[0], owned: ownedIds.length, hidden: counts[1] },
    items: items.map((i) => ({ ...i, holder: held.get(String(i._id)) || null })),
  };
};

const num = (v, name, min, max, fallback) => {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new SpecialIdError(`${name} must be from ${min} to ${max}.`);
  return Math.round(n);
};

/** adds IDs for sale; returns what was added and what was skipped (with the reason) */
const create = async ({ ids, price, durationDays, isActive, isFeatured }) => {
  const names = parseIds(ids);
  if (!names.length) throw new SpecialIdError("Enter the special IDs.");
  if (names.length > 500) throw new SpecialIdError("At most 500 IDs at a time.");
  const coins = num(price, "Price", 0, 1e12, null);
  if (coins === null) throw new SpecialIdError("Enter the price in coins.");
  const days = num(durationDays, "Days", 1, FOREVER_DAYS, 30);
  const added = [];
  const skipped = [];
  let sort = ((await StoreItem.findOne({ category: "special_id" }).sort({ sort: -1 }).select("sort").lean())?.sort || 0) + 1;
  for (const name of names) {
    const why = await blocked(name);
    if (why) {
      skipped.push({ id: name, reason: why });
      continue;
    }
    await StoreItem.create({ category: "special_id", name, price: coins, durationDays: days, isActive: isActive !== false && isActive !== "false", isFeatured: isFeatured === true || isFeatured === "true", sort: sort++ });
    added.push(name);
  }
  return { added, skipped };
};

const update = async (id, body = {}) => {
  const item = oid(id) && (await StoreItem.findOne({ _id: id, category: "special_id" }));
  if (!item) throw new SpecialIdError("Special ID not found.");
  if (body.name !== undefined && clean(body.name, 16) !== item.name) {
    const name = clean(body.name, 16);
    if ((await holders([item._id])).size) throw new SpecialIdError("Someone holds this ID; take it back before renaming.");
    const why = await blocked(name, item._id);
    if (why) throw new SpecialIdError(`${name}: ${why}.`);
    item.name = name;
  }
  item.price = num(body.price, "Price", 0, 1e12, item.price);
  item.durationDays = num(body.durationDays, "Days", 1, FOREVER_DAYS, item.durationDays);
  item.sort = num(body.sort, "Order", -1e6, 1e6, item.sort);
  if (body.isActive !== undefined) item.isActive = body.isActive === true || body.isActive === "true";
  if (body.isFeatured !== undefined) item.isFeatured = body.isFeatured === true || body.isFeatured === "true";
  await item.save();
  return item.toObject();
};

const remove = async (id) => {
  const item = oid(id) && (await StoreItem.findOne({ _id: id, category: "special_id" }).lean());
  if (!item) throw new SpecialIdError("Special ID not found.");
  if ((await holders([item._id])).size) throw new SpecialIdError("Someone holds this ID; take it back first.");
  await Promise.all([StoreItem.deleteOne({ _id: item._id }), Inventory.deleteMany({ itemId: item._id })]);
  return item;
};

/**
 * Gives a special ID to a user: one from the list (itemId) or a new one typed by the admin (name; kept out of the Mall).
 * days 0 = permanent. The user wears it at once.
 */
const give = async ({ dreamId, itemId, name, days, by = "" }) => {
  const key = clean(dreamId, 30);
  if (!key) throw new SpecialIdError("Enter the user's Dream ID.");
  const user = await User.findOne({ $or: [{ uniqueId: key }, { specialId: exact(key) }] }).select(`${userCols} isBlock`).lean();
  if (!user) throw new SpecialIdError("No user with this Dream ID.");
  let item;
  if (itemId) {
    item = oid(itemId) && (await StoreItem.findOne({ _id: itemId, category: "special_id" }).lean());
    if (!item) throw new SpecialIdError("Special ID not found.");
  } else {
    const id = clean(name, 16);
    if (!id) throw new SpecialIdError("Choose or type the special ID.");
    const existing = await StoreItem.findOne({ category: "special_id", name: exact(id) }).lean();
    if (existing) item = existing;
    else {
      const why = await blocked(id);
      if (why) throw new SpecialIdError(`${id}: ${why}.`);
      item = (await StoreItem.create({ category: "special_id", name: id, price: 0, durationDays: 30, isActive: false })).toObject();
    }
  }
  const reason = await store.specialIdTakenBy(item, user._id);
  if (reason) throw new SpecialIdError(reason);
  const forDays = num(days, "Days", 0, FOREVER_DAYS, 30) || FOREVER_DAYS;
  const expiresAt = new Date(Date.now() + forDays * DAY);
  await Inventory.updateMany({ userId: user._id, category: "special_id", isEquipped: true }, { $set: { isEquipped: false } });
  await Inventory.updateOne(
    { userId: user._id, itemId: item._id },
    { $set: { expiresAt, category: "special_id", isEquipped: true }, $setOnInsert: { userId: user._id, itemId: item._id } },
    { upsert: true },
  );
  await store.syncEquipped(user._id);
  return { user: await User.findById(user._id).select(userCols).lean(), id: item.name, expiresAt, permanent: forDays >= FOREVER_DAYS, by };
};

/** takes a special ID back from whoever holds it */
const revoke = async (itemId) => {
  const item = oid(itemId) && (await StoreItem.findOne({ _id: itemId, category: "special_id" }).lean());
  if (!item) throw new SpecialIdError("Special ID not found.");
  const rows = await Inventory.find({ itemId: item._id, expiresAt: { $gt: new Date() } }).select("userId").lean();
  if (!rows.length) throw new SpecialIdError("No one holds this ID.");
  await Inventory.deleteMany({ itemId: item._id });
  for (const r of rows) await store.syncEquipped(r.userId);
  const user = await User.findById(rows[0].userId).select(userCols).lean();
  return { id: item.name, user };
};

module.exports = { SpecialIdError, FOREVER_DAYS, parseIds, list, create, update, remove, give, revoke };
