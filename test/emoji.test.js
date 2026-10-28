//Emoji Chatroom: default packs, normal emojis from text, pictures / GIFs, what the app gets and what a room may show.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_EMOJI || "mongodb://127.0.0.1:27017/dreamlive_emoji_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const { EmojiPack, Emoji } = require("../models/emoji.model");
const svc = require("../util/emoji.service");

const bundled = (id) => (id === "ordinary_old" ? { id, url: "storage/stickers/old.webp" } : null);

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([EmojiPack.init(), Emoji.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("first start: Classic emojis and the bundled animated stickers", async () => {
  await svc.ensureDefaults();
  await svc.ensureDefaults(); //only once
  const list = await svc.packs();
  assert.deepEqual(list.map((p) => p.name), ["Classic", "Animated", "Love"]);
  assert.ok(list[0].emojis.length > 80);
  assert.equal(list[0].emojis[0].type, "emoji");
  assert.equal(list[0].emojis.find((e) => e.char === "❤️")?.char, "❤️");
  assert.equal(list[1].emojis[0].type, "animated");
  assert.match(list[1].emojis[0].url, /^storage\/stickers\/ordinary_.+\.webp$/);
});

test("emojis from text keep skin tones, flags and families together", () => {
  assert.deepEqual(svc.emojisIn("hi 👍🏽 🇮🇳 👨‍👩‍👧 ok ❤️"), ["👍🏽", "🇮🇳", "👨‍👩‍👧", "❤️"]);
});

test("admin: packs, normal emojis, pictures and GIFs; the room shows only active ones", async () => {
  const pack = await svc.savePack(null, { name: "Party", icon: "🎉" });
  await assert.rejects(svc.savePack(null, { name: " " }), /pack name/);
  const t = await svc.addText(pack._id, "🎉🎉🥳 abc 🍾");
  assert.deepEqual(t, { added: 3, skipped: 0 }); // the repeated 🎉 counts once
  assert.deepEqual(await svc.addText(pack._id, "🥳🎊"), { added: 1, skipped: 1 });
  await assert.rejects(svc.addText(pack._id, "no emoji here"), /at least one emoji/);

  await svc.addFiles(pack._id, ["storage/dance.gif", "storage/cake.png", "storage/spin.webp"], "animated");
  const all = await svc.adminEmojis(pack._id);
  assert.deepEqual(all.map((e) => e.type), ["emoji", "emoji", "emoji", "emoji", "animated", "animated", "animated"]);
  const png = all.find((e) => e.image === "storage/cake.png");
  await svc.updateEmoji(png._id, { type: "image", name: "Cake" });

  //pictures / animations can be sent as stickers; normal emojis cannot
  const gif = all.find((e) => e.image === "storage/dance.gif");
  assert.deepEqual(await svc.resolveSticker(String(gif._id), bundled), { id: String(gif._id), url: "storage/dance.gif" });
  assert.equal(await svc.resolveSticker(String(all[0]._id), bundled), null);

  //a hidden emoji or a hidden pack is not shown or sent
  await svc.updateEmoji(gif._id, { isActive: false });
  assert.equal(await svc.resolveSticker(String(gif._id), bundled), null);
  await svc.updateEmoji(gif._id, { isActive: true });
  await svc.savePack(String(pack._id), { isActive: false });
  assert.equal((await svc.packs()).some((p) => p.name === "Party"), false);
  assert.equal(await svc.resolveSticker(String(gif._id), bundled), null);
  await svc.savePack(String(pack._id), { isActive: true });
  const party = (await svc.packs()).find((p) => p.name === "Party");
  assert.equal(party.emojis.find((e) => e.url === "storage/cake.png").type, "image");

  //bundled sticker ids from older apps: imported ones follow the admin, others use the bundled art
  const animated = (await svc.packs()).find((p) => p.name === "Animated");
  const legacy = await Emoji.findOne({ packId: animated._id }).lean();
  assert.equal((await svc.resolveSticker(legacy.legacyId, bundled)).id, String(legacy._id));
  await svc.updateEmoji(legacy._id, { isActive: false });
  assert.equal(await svc.resolveSticker(legacy.legacyId, bundled), null);
  assert.equal((await svc.resolveSticker("ordinary_old", bundled)).url, "storage/stickers/old.webp");

  //delete
  assert.deepEqual(await svc.removeEmojis([String(gif._id)]), { removed: 1 });
  await svc.removePack(String(pack._id));
  assert.equal(await Emoji.countDocuments({ packId: pack._id }), 0);
  const counts = await svc.adminPacks();
  assert.deepEqual(counts.map((p) => p.name), ["Classic", "Animated", "Love"]);
  assert.ok(counts[0].byType.emoji > 80);
});
