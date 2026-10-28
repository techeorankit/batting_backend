const mongoose = require("mongoose");

const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const User = require("../models/user.model");
const coin = require("./coin.service");
const { HISTORY_TYPE, WEARABLE_CATEGORIES } = require("../types/constant");

class StoreError extends Error {}

const DAY = 24 * 3600 * 1000;
const emptyEquip = { itemId: null, name: "", image: "", animation: "" };

//rebuilds User.equipped (and the special ID in use) from the bag; only unexpired, equipped items count
const syncEquipped = async (userId) => {
  const now = new Date();
  const rows = await Inventory.find({ userId, isEquipped: true, expiresAt: { $gt: now } }).populate("itemId", "name image animation").lean();
  const equipped = Object.fromEntries(WEARABLE_CATEGORIES.map((c) => [c, { ...emptyEquip }]));
  let specialId = "";
  for (const r of rows) {
    if (!r.itemId) continue;
    if (r.category === "special_id") specialId = r.itemId.name;
    else equipped[r.category] = { itemId: r.itemId._id, name: r.itemId.name, image: r.itemId.image, animation: r.itemId.animation };
  }
  await User.updateOne({ _id: userId }, { $set: { equipped, specialId } });
  return equipped;
};

//a special ID belongs to one person at a time and can never copy someone's normal ID
const specialIdTakenBy = async (item, ownerId) => {
  const holder = await Inventory.findOne({ itemId: item._id, expiresAt: { $gt: new Date() }, userId: { $ne: ownerId } }).select("userId").lean();
  if (holder) return "This special ID already belongs to someone.";
  if (await User.exists({ _id: { $ne: ownerId }, $or: [{ uniqueId: item.name }, { specialId: item.name }] })) return "This ID is already used by another account.";
  return null;
};

const listItems = async ({ category, onlyActive = true }) => {
  const filter = {};
  if (onlyActive) filter.isActive = true;
  if (category) filter.category = category;
  const items = await StoreItem.find(filter).sort({ isFeatured: -1, sort: 1, price: 1 }).lean();
  //special IDs someone already owns are shown as taken
  const ids = items.filter((i) => i.category === "special_id").map((i) => i._id);
  if (!ids.length) return items;
  const taken = new Set((await Inventory.distinct("itemId", { itemId: { $in: ids }, expiresAt: { $gt: new Date() } })).map(String));
  return items.map((i) => (i.category === "special_id" ? { ...i, isTaken: taken.has(String(i._id)) } : i));
};

/**
 * Buys one period of an item for yourself or as a gift. Coins are spent through coin.spend (idempotent, never negative).
 * Owning the item already extends it; the first purchase of a category for yourself is equipped automatically.
 */
const purchase = async ({ userId, itemId, requestId, receiverId }) => {
  if (!mongoose.Types.ObjectId.isValid(itemId)) throw new StoreError("Invalid item.");
  const item = await StoreItem.findOne({ _id: itemId, isActive: true }).lean();
  if (!item) throw new StoreError("This item is not available.");

  const ownerId = receiverId && String(receiverId) !== String(userId) ? receiverId : userId;
  if (!mongoose.Types.ObjectId.isValid(ownerId)) throw new StoreError("Invalid receiver.");

  const [buyer, owner] = await Promise.all([User.findById(userId).select("_id isVip isBlock").lean(), User.findById(ownerId).select("_id isVip isBlock").lean()]);
  if (!buyer || buyer.isBlock) throw new StoreError("User not allowed.");
  if (!owner || owner.isBlock) throw new StoreError("Receiver not found.");
  if (item.vipOnly && !owner.isVip) throw new StoreError("This item is for VIP members only.");
  if (item.category === "special_id") {
    const reason = await specialIdTakenBy(item, ownerId);
    if (reason) throw new StoreError(reason);
  }

  let paid;
  try {
    paid = await coin.spend({
      userId,
      amount: item.price,
      requestId,
      type: HISTORY_TYPE.STORE_PURCHASE,
      fields: { receiverUserId: String(ownerId) !== String(userId) ? ownerId : undefined, validity: item.durationDays, validityType: "days", price: item.price },
    });
  } catch (error) {
    if (error instanceof coin.CoinError) throw new StoreError(error.message);
    throw error;
  }
  if (paid.duplicate) return { duplicate: true };

  const now = Date.now();
  const existing = await Inventory.findOne({ userId: ownerId, itemId: item._id }).lean();
  const base = existing && existing.expiresAt.getTime() > now ? existing.expiresAt.getTime() : now;
  const expiresAt = new Date(base + item.durationDays * DAY);

  const hasEquipped = await Inventory.exists({ userId: ownerId, category: item.category, isEquipped: true, expiresAt: { $gt: new Date() } });
  const autoEquip = String(ownerId) === String(userId) && !hasEquipped;

  await Inventory.updateOne(
    { userId: ownerId, itemId: item._id },
    {
      $set: { expiresAt, category: item.category, ...(autoEquip ? { isEquipped: true } : {}), ...(String(ownerId) !== String(userId) ? { giftedBy: userId } : {}) },
      $setOnInsert: { userId: ownerId, itemId: item._id },
    },
    { upsert: true },
  );
  if (autoEquip) await syncEquipped(ownerId);

  return { duplicate: false, coin: paid.coin, expiresAt, equipped: autoEquip, gifted: String(ownerId) !== String(userId) };
};

const bag = async (userId) => {
  const now = new Date();
  const rows = await Inventory.find({ userId, expiresAt: { $gt: now } }).sort({ category: 1, expiresAt: -1 }).populate("itemId", "name image animation category price durationDays").lean();
  return rows.filter((r) => r.itemId).map((r) => ({ _id: r._id, category: r.category, isEquipped: r.isEquipped, expiresAt: r.expiresAt, item: r.itemId, giftedBy: r.giftedBy }));
};

//equip one item per category (or unequip with equip=false)
const setEquipped = async ({ userId, inventoryId, equip }) => {
  if (!mongoose.Types.ObjectId.isValid(inventoryId)) throw new StoreError("Invalid item.");
  const row = await Inventory.findOne({ _id: inventoryId, userId }).lean();
  if (!row) throw new StoreError("Item not in your bag.");
  if (equip && row.expiresAt <= new Date()) throw new StoreError("This item has expired.");

  if (equip) await Inventory.updateMany({ userId, category: row.category, isEquipped: true }, { $set: { isEquipped: false } });
  await Inventory.updateOne({ _id: row._id }, { $set: { isEquipped: Boolean(equip) } });
  return syncEquipped(userId);
};

//hourly: users whose equipped item expired get it removed from their profile
const expireEquipped = async () => {
  const userIds = await Inventory.distinct("userId", { isEquipped: true, expiresAt: { $lte: new Date() } });
  await Inventory.updateMany({ isEquipped: true, expiresAt: { $lte: new Date() } }, { $set: { isEquipped: false } });
  for (const id of userIds) await syncEquipped(id);
  return userIds.length;
};

module.exports = { StoreError, listItems, purchase, bag, setEquipped, syncEquipped, expireEquipped, specialIdTakenBy };
