//Mall Items (admin): send an item straight to a user's bag (Dream ID), free. Owning it already extends it; a category the
//user wears nothing of gets it equipped. A special ID still belongs to one person at a time.
const mongoose = require("mongoose");

const StoreItem = require("../models/storeItem.model");
const Inventory = require("../models/inventory.model");
const User = require("../models/user.model");
const store = require("./store.service");

class MallGiveError extends Error {}

const DAY = 24 * 3600 * 1000;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

const give = async ({ itemId, dreamId, days }) => {
  const id = clean(dreamId, 30);
  if (!id) throw new MallGiveError("Enter the user's Dream ID.");
  if (!mongoose.Types.ObjectId.isValid(itemId)) throw new MallGiveError("Invalid item.");
  const [item, user] = await Promise.all([
    StoreItem.findById(itemId).lean(),
    User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("_id name uniqueId isBlock").lean(),
  ]);
  if (!item) throw new MallGiveError("Item not found.");
  if (!user) throw new MallGiveError(`No user with Dream ID ${id}.`);
  if (item.category === "special_id") {
    const reason = await store.specialIdTakenBy(item, user._id);
    if (reason) throw new MallGiveError(reason);
  }
  const d = days === undefined || days === "" || days === null ? item.durationDays : Number(days);
  if (!Number.isFinite(d) || d < 1 || d > 36500) throw new MallGiveError("Days must be from 1 to 36500.");

  const now = Date.now();
  const existing = await Inventory.findOne({ userId: user._id, itemId: item._id }).lean();
  const base = existing && existing.expiresAt.getTime() > now ? existing.expiresAt.getTime() : now;
  const expiresAt = new Date(base + d * DAY);
  const wearing = await Inventory.exists({ userId: user._id, category: item.category, isEquipped: true, expiresAt: { $gt: new Date() } });
  await Inventory.updateOne(
    { userId: user._id, itemId: item._id },
    { $set: { expiresAt, category: item.category, ...(wearing ? {} : { isEquipped: true }) }, $setOnInsert: { userId: user._id, itemId: item._id } },
    { upsert: true },
  );
  if (!wearing) await store.syncEquipped(user._id);
  return { user, item, expiresAt, equipped: !wearing };
};

module.exports = { MallGiveError, give };
