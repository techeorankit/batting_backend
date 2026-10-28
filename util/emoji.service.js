//Emoji Chatroom: emoji packs for the party-room chat. Normal emojis are typed into messages; pictures and animations are sent
//as stickers (shown in the chat and above the sender's seat). The bundled stickers become the first animated packs.
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");

const { EmojiPack, Emoji, EMOJI_TYPES } = require("../models/emoji.model");
const { deleteFile } = require("./deletefile");

class EmojiError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const oid = (v) => (mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(String(v)) : null);
const bool = (v, fallback) => (v === undefined ? fallback : v === true || v === "true");
const int = (v, fallback = 0) => (Number.isFinite(Number(v)) && v !== "" ? Math.round(Number(v)) : fallback);

//the emoji characters of a text (keeps flags, skin tones and joined emojis together)
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const emojisIn = (text) => [...segmenter.segment(String(text || ""))].map((s) => s.segment).filter((g) => EMOJI_RE.test(g));

const CLASSIC =
  "😀😃😄😁😆😅😂🤣😊😇🙂😉😍🥰😘😋😜🤪😎🤩🥳😏😒😔😢😭😤😡🤬😱😳🤔🤗🤭🤫😴🤤😷🤒🥺😈👻💀🤡💩👍👎👏🙌🙏💪👋🤝✌️🤞👌🫶❤️🧡💛💚💙💜🖤💔💯🔥✨🎉🎊🎁🌹💐⭐🌙☀️🍀🎂🍰☕🍺🎵🎤🎧💎👑💰🚀";

// ───────── App ─────────

let cache = null;
let cachedAt = 0;
const clearCache = () => {
  cache = null;
};

const shape = (e) => ({ _id: e._id, type: e.type, char: e.char, url: e.image, name: e.name });

/** active packs with their active emojis, in order (cached 30 s) */
const packs = async () => {
  if (cache && Date.now() - cachedAt < 30 * 1000) return cache;
  const list = await EmojiPack.find({ isActive: true }).sort({ sort: 1, createdAt: 1 }).lean();
  const emojis = await Emoji.find({ packId: { $in: list.map((p) => p._id) }, isActive: true }).sort({ sort: 1, createdAt: 1 }).lean();
  cache = list
    .map((p) => ({ _id: p._id, name: p.name, icon: p.icon, emojis: emojis.filter((e) => String(e.packId) === String(p._id)).map(shape) }))
    .filter((p) => p.emojis.length);
  cachedAt = Date.now();
  return cache;
};

/** a picture / animation the room can show as a sticker: by its id, or by the bundled sticker id older apps send */
const stickerFor = async (id) => {
  const key = String(id || "").slice(0, 64);
  if (!key) return null;
  const e = oid(key) ? await Emoji.findOne({ _id: key, isActive: true, type: { $ne: "emoji" } }).lean() : await Emoji.findOne({ legacyId: key, isActive: true }).lean();
  if (!e) return null;
  if (!(await EmojiPack.exists({ _id: e.packId, isActive: true }))) return null;
  return { id: String(e._id), url: e.image };
};

/** the sticker for a voiceSticker id; a bundled id the admin has not imported falls back to the bundled art */
const resolveSticker = async (id, bundled) => {
  const found = await stickerFor(id);
  if (found) return found;
  if (!id || oid(id) || (await Emoji.exists({ legacyId: id }))) return null;
  return bundled(id);
};

// ───────── Defaults ─────────

/** first start: a Classic pack of normal emojis and the bundled animated stickers as two packs */
const ensureDefaults = async () => {
  if (await EmojiPack.exists({})) return;
  const classic = await EmojiPack.create({ name: "Classic", icon: "😀", sort: 1 });
  await Emoji.insertMany(emojisIn(CLASSIC).map((char, i) => ({ packId: classic._id, type: "emoji", char, sort: i + 1 })));
  const file = path.join(__dirname, "..", "scripts", "seed-assets", "stickers", "manifest.json");
  if (!fs.existsSync(file)) return;
  const m = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [key, name, icon, sort] of [["ordinary", "Animated", "🎬", 2], ["cp", "Love", "💕", 3]]) {
    if (!(m[key] || []).length) continue;
    const pack = await EmojiPack.create({ name, icon, sort });
    await Emoji.insertMany(m[key].map((s, i) => ({ packId: pack._id, type: "animated", image: `storage/stickers/${s.file}`, sort: i + 1, legacyId: s.id })));
  }
  clearCache();
};

// ───────── Admin ─────────

const adminPacks = async () => {
  const [list, counts] = await Promise.all([
    EmojiPack.find({}).sort({ sort: 1, createdAt: 1 }).lean(),
    Emoji.aggregate([{ $group: { _id: { pack: "$packId", type: "$type" }, n: { $sum: 1 } } }]),
  ]);
  return list.map((p) => {
    const mine = counts.filter((c) => String(c._id.pack) === String(p._id));
    return { ...p, total: mine.reduce((t, c) => t + c.n, 0), byType: Object.fromEntries(mine.map((c) => [c._id.type, c.n])) };
  });
};

const savePack = async (id, body = {}, iconFile = "") => {
  const name = clean(body.name, 30);
  const set = {};
  if (!id || body.name !== undefined) {
    if (!name) throw new EmojiError("Enter the pack name.");
    set.name = name;
  }
  if (iconFile) set.icon = iconFile;
  else if (body.icon !== undefined) set.icon = clean(body.icon, 16);
  if (body.sort !== undefined) set.sort = int(body.sort);
  if (body.isActive !== undefined) set.isActive = bool(body.isActive, true);
  let doc;
  if (id) {
    if (!oid(id)) throw new EmojiError("Invalid pack.");
    const old = await EmojiPack.findById(id).lean();
    if (!old) throw new EmojiError("Pack not found.");
    doc = await EmojiPack.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
    if (iconFile && old.icon.startsWith("storage/")) deleteFile({ path: old.icon });
  } else {
    if (set.sort === undefined) set.sort = (await EmojiPack.countDocuments()) + 1;
    doc = (await EmojiPack.create(set)).toObject();
  }
  clearCache();
  return doc;
};

const removePack = async (id) => {
  if (!oid(id)) throw new EmojiError("Invalid pack.");
  const pack = await EmojiPack.findByIdAndDelete(id).lean();
  if (!pack) throw new EmojiError("Pack not found.");
  const files = await Emoji.find({ packId: pack._id, image: /^storage\/(?!stickers\/)/ }).select("image").lean();
  await Emoji.deleteMany({ packId: pack._id });
  for (const f of files) deleteFile({ path: f.image });
  if (pack.icon.startsWith("storage/")) deleteFile({ path: pack.icon });
  clearCache();
  return pack;
};

const adminEmojis = async (packId) => {
  if (!oid(packId)) throw new EmojiError("Choose a pack.");
  return Emoji.find({ packId }).sort({ sort: 1, createdAt: 1 }).lean();
};

const nextSort = async (packId) => ((await Emoji.findOne({ packId }).sort({ sort: -1 }).select("sort").lean())?.sort || 0) + 1;

/** normal emojis: every emoji in the text, skipping ones the pack already has */
const addText = async (packId, text) => {
  if (!oid(packId) || !(await EmojiPack.exists({ _id: packId }))) throw new EmojiError("Choose a pack.");
  const chars = [...new Set(emojisIn(text))];
  if (!chars.length) throw new EmojiError("Paste or type at least one emoji.");
  if (chars.length > 300) throw new EmojiError("At most 300 emojis at a time.");
  const have = new Set((await Emoji.find({ packId, type: "emoji" }).select("char").lean()).map((e) => e.char));
  const fresh = chars.filter((c) => !have.has(c));
  let sort = await nextSort(packId);
  if (fresh.length) await Emoji.insertMany(fresh.map((char) => ({ packId, type: "emoji", char, sort: sort++ })));
  clearCache();
  return { added: fresh.length, skipped: chars.length - fresh.length };
};

/** pictures / animations: GIF is always animated; other files take the chosen type */
const addFiles = async (packId, files = [], type = "") => {
  if (!oid(packId) || !(await EmojiPack.exists({ _id: packId }))) {
    files.forEach((f) => deleteFile({ path: f }));
    throw new EmojiError("Choose a pack.");
  }
  if (!files.length) throw new EmojiError("Choose the pictures or GIFs.");
  let sort = await nextSort(packId);
  const docs = files.map((f) => ({ packId, image: f, sort: sort++, type: /\.gif$/i.test(f) ? "animated" : type === "animated" ? "animated" : "image", name: path.basename(f).replace(/\.[^.]+$/, "").slice(0, 40) }));
  await Emoji.insertMany(docs);
  clearCache();
  return { added: docs.length };
};

const updateEmoji = async (id, body = {}) => {
  if (!oid(id)) throw new EmojiError("Invalid emoji.");
  const e = await Emoji.findById(id).lean();
  if (!e) throw new EmojiError("Emoji not found.");
  const set = {};
  if (body.name !== undefined) set.name = clean(body.name, 40);
  if (body.sort !== undefined) set.sort = int(body.sort, e.sort);
  if (body.isActive !== undefined) set.isActive = bool(body.isActive, true);
  if (body.type !== undefined && e.type !== "emoji") {
    if (!["image", "animated"].includes(body.type)) throw new EmojiError("Choose picture or animation.");
    set.type = body.type;
  }
  if (body.char !== undefined && e.type === "emoji") {
    const c = emojisIn(body.char)[0];
    if (!c) throw new EmojiError("Enter an emoji.");
    set.char = c;
  }
  if (body.packId !== undefined) {
    if (!oid(body.packId) || !(await EmojiPack.exists({ _id: body.packId }))) throw new EmojiError("Choose a pack.");
    set.packId = body.packId;
  }
  const doc = await Emoji.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
  clearCache();
  return doc;
};

const removeEmojis = async (ids = []) => {
  const list = (Array.isArray(ids) ? ids : [ids]).map(oid).filter(Boolean);
  if (!list.length) throw new EmojiError("Choose emojis.");
  const docs = await Emoji.find({ _id: { $in: list } }).select("image").lean();
  await Emoji.deleteMany({ _id: { $in: list } });
  for (const d of docs) if (/^storage\/(?!stickers\/)/.test(d.image || "")) deleteFile({ path: d.image });
  clearCache();
  return { removed: docs.length };
};

module.exports = { EmojiError, EMOJI_TYPES, emojisIn, packs, stickerFor, resolveSticker, ensureDefaults, clearCache, adminPacks, savePack, removePack, adminEmojis, addText, addFiles, updateEmoji, removeEmojis };
