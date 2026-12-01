const mongoose = require("mongoose");
const { AppNavItem, AppNavStyle, NAV_BARS, NAV_TAB_SCREENS, NAV_SCREENS, NAV_ICONS } = require("../models/appNav.model");

class AppNavError extends Error {}

const MAX_BOTTOM_ITEMS = 7;
const HEX = /^#[0-9a-f]{6}$/i;

//the starting navigation; written once when a bar has no items yet (the admin changes it afterwards)
const DEFAULTS = {
  bottom: [
    { label: "Rooms", screen: "party", iconName: "mic" },
    { label: "Moments", screen: "moments", iconName: "photo" },
    { label: "Messages", screen: "messages", iconName: "chat" },
    { label: "Profile", screen: "me", iconName: "person" },
  ],
  top: [
    { label: "My", screen: "myRoom", iconName: "crown" },
    { label: "Party", screen: "party", iconName: "celebration" },
    { label: "Live", screen: "live", iconName: "videocam" },
    { label: "Game", screen: "games", iconName: "sports_esports" },
    { label: "Search", screen: "search", iconName: "search", placement: "button" },
    { label: "Create", screen: "create", iconName: "add", placement: "button" },
  ],
};

const ensureDefaults = async (bar) => {
  if (await AppNavItem.exists({ bar })) return;
  const docs = DEFAULTS[bar].map((d, i) => ({ bar, sort: i, ...d }));
  //two first requests at the same time: only write when still empty
  if (!(await AppNavItem.exists({ bar }))) await AppNavItem.insertMany(docs);
};

const barOf = (v) => {
  const bar = String(v || "").toLowerCase();
  if (!NAV_BARS.includes(bar)) throw new AppNavError("Choose the bar: bottom or top.");
  return bar;
};

//checks one item as it would be after a change
const validate = (item) => {
  if (!String(item.label || "").trim()) throw new AppNavError("Enter the label.");
  if (String(item.label).trim().length > 20) throw new AppNavError("The label can be at most 20 characters.");
  if (!NAV_SCREENS.includes(item.screen)) throw new AppNavError("Choose what the item opens.");
  if (item.screen === "link" && !/^https:\/\/\S+$/i.test(String(item.link || ""))) throw new AppNavError("The link must start with https://");
  if (item.iconName && !NAV_ICONS.includes(item.iconName)) throw new AppNavError("Unknown icon.");
};

//the bottom bar must keep at least one visible tab page, at most MAX_BOTTOM_ITEMS visible items and one centre button
const checkBottom = async (changedId, next) => {
  const items = await AppNavItem.find({ bar: "bottom" }).lean();
  const after = items.map((i) => (String(i._id) === String(changedId) ? { ...i, ...next } : i)).filter((i) => i !== null && !i.__deleted);
  if (!changedId && next) after.push(next);
  const visible = after.filter((i) => i.isVisible !== false);
  if (!visible.some((i) => NAV_TAB_SCREENS.includes(i.screen) && i.isEnabled !== false)) {
    throw new AppNavError("The bottom bar needs at least one visible, enabled page (Rooms, Moments, Messages, Profile, Match, Explore, Games or Live).");
  }
  if (visible.length > MAX_BOTTOM_ITEMS) throw new AppNavError(`The bottom bar can show at most ${MAX_BOTTOM_ITEMS} items. Hide one first.`);
};

const parseItem = (body, existing = {}) => {
  const b = body || {};
  const has = (k) => b[k] !== undefined;
  const bool = (v) => v === true || v === "true";
  const out = {};
  if (has("label")) out.label = String(b.label).trim();
  if (has("screen")) out.screen = String(b.screen).trim();
  if (has("link")) out.link = String(b.link).trim();
  if (has("iconName")) out.iconName = String(b.iconName).trim();
  if (has("isVisible")) out.isVisible = bool(b.isVisible);
  if (has("isEnabled")) out.isEnabled = bool(b.isEnabled);
  if (has("disabledMessage")) out.disabledMessage = String(b.disabledMessage).trim().slice(0, 80);
  if (has("badge")) out.badge = String(b.badge).trim().slice(0, 6);
  if (has("isCenter")) out.isCenter = bool(b.isCenter);
  if (has("placement")) out.placement = b.placement === "button" ? "button" : "tab";
  if (has("sort")) out.sort = Number(b.sort) || 0;
  if (has("removeIcon") && bool(b.removeIcon)) out.icon = "";
  if (has("removeActiveIcon") && bool(b.removeActiveIcon)) out.activeIcon = "";
  validate({ ...existing, ...out });
  return out;
};

const list = async (bar) => {
  const b = barOf(bar);
  await ensureDefaults(b);
  const [items, style] = await Promise.all([AppNavItem.find({ bar: b }).sort({ sort: 1, createdAt: 1 }).lean(), AppNavStyle.findOne({ bar: b }).lean()]);
  return { bar: b, items, style: style || { bar: b } };
};

const create = async (body, files = {}) => {
  const bar = barOf(body?.bar);
  await ensureDefaults(bar);
  const fields = parseItem(body);
  if (!fields.label || !fields.screen) throw new AppNavError("Enter the label and choose what the item opens.");
  const count = await AppNavItem.countDocuments({ bar });
  const doc = { bar, sort: count, ...fields, ...files };
  if (bar === "bottom") await checkBottom(null, { isVisible: true, isEnabled: true, ...doc });
  if (bar === "bottom" && doc.isCenter) await AppNavItem.updateMany({ bar, isCenter: true }, { $set: { isCenter: false } });
  return AppNavItem.create(doc);
};

const update = async (id, body, files = {}) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new AppNavError("Invalid id.");
  const existing = await AppNavItem.findById(id).lean();
  if (!existing) throw new AppNavError("Item not found.");
  const set = { ...parseItem(body, existing), ...files };
  if (existing.bar === "bottom") await checkBottom(id, set);
  if (existing.bar === "bottom" && set.isCenter) await AppNavItem.updateMany({ bar: "bottom", isCenter: true, _id: { $ne: existing._id } }, { $set: { isCenter: false } });
  const updated = await AppNavItem.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true });
  return { existing, updated };
};

const remove = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new AppNavError("Invalid id.");
  const existing = await AppNavItem.findById(id).lean();
  if (!existing) throw new AppNavError("Item not found.");
  if (existing.bar === "bottom") await checkBottom(id, { __deleted: true, isVisible: false });
  await AppNavItem.deleteOne({ _id: existing._id });
  return existing;
};

//new order of a bar: ids from first to last
const reorder = async (bar, ids) => {
  const b = barOf(bar);
  const list = (Array.isArray(ids) ? ids : String(ids || "").split(",")).map((s) => String(s).trim()).filter((s) => mongoose.Types.ObjectId.isValid(s));
  await AppNavItem.bulkWrite(list.map((id, i) => ({ updateOne: { filter: { _id: id, bar: b }, update: { $set: { sort: i } } } })));
};

const saveStyle = async (bar, body, files = {}) => {
  const b = barOf(bar);
  const set = { ...files };
  for (const k of ["backgroundColor", "activeColor", "textColor", "activeTextColor"]) {
    if (body?.[k] === undefined) continue;
    const v = String(body[k]).trim();
    if (v && !HEX.test(v)) throw new AppNavError("Colours must look like #RRGGBB.");
    set[k] = v;
  }
  const existing = await AppNavStyle.findOne({ bar: b }).lean();
  if (body?.removeBackgroundImage === true || body?.removeBackgroundImage === "true") set.backgroundImage = "";
  const style = await AppNavStyle.findOneAndUpdate({ bar: b }, { $set: set, $setOnInsert: { bar: b } }, { new: true, upsert: true });
  return { existing, style };
};

//what the app reads: visible items in order, and each bar's look
const appConfig = async () => {
  await Promise.all(NAV_BARS.map(ensureDefaults));
  const [items, styles] = await Promise.all([
    AppNavItem.find({ isVisible: true }).sort({ sort: 1, createdAt: 1 }).select("-createdAt -isVisible").lean(),
    AppNavStyle.find({}).select("-_id -createdAt").lean(),
  ]);
  const out = { version: "" };
  let latest = 0;
  for (const bar of NAV_BARS) {
    const style = styles.find((s) => s.bar === bar) || { bar };
    const barItems = items.filter((i) => i.bar === bar);
    for (const x of [style, ...barItems]) latest = Math.max(latest, new Date(x.updatedAt || 0).getTime());
    out[bar] = { style, items: barItems };
  }
  out.version = String(latest);
  return out;
};

module.exports = { AppNavError, list, create, update, remove, reorder, saveStyle, appConfig, DEFAULTS, MAX_BOTTOM_ITEMS };
