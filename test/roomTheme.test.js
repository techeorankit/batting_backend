//Chatroom Theme: the default background of every room, the owner's choice, and a theme the admin fixes on one room.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};
global.io = { in: () => ({ emit: () => {} }) };

const url = process.env.TEST_MONGO_URL_ROOM_THEME || "mongodb://127.0.0.1:27017/dreamlive_roomtheme_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const svc = require("../util/roomTheme.service");
const { updateConfig, clearCache, getConfig } = require("../util/royalConfig");

let n = 0;
const room = async (extra = {}) => {
  const owner = await User.create({ name: `owner${++n}`, uniqueId: String(58000000 + n), firebaseUid: `rt-${n}` });
  return VoiceRoom.create({ roomId: String(900000 + n), channel: `rt-channel-${n}`, name: `Room ${n}`, ownerId: owner._id, isActive: false, ...extra });
};

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), VoiceRoom.init()]);
  clearCache();
  await updateConfig({
    roomThemes: [
      { key: "lake", name: "Lake", image: "storage/themes/lake.jpg", isActive: true },
      { key: "galaxy", name: "Galaxy", image: "storage/themes/galaxy.jpg", isActive: true },
    ],
  });
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("a new room shows the default theme; the admin can change the default", async () => {
  const r = await room();
  assert.equal(r.theme, "");
  assert.deepEqual(await svc.backgroundOf(r), { image: "storage/themes/lake.jpg", key: "lake", source: "default", locked: false }); //first theme
  await svc.setDefault("galaxy");
  assert.equal((await svc.backgroundOf(r)).image, "storage/themes/galaxy.jpg");
  //an unknown theme (old rooms had "royal") also shows the default
  assert.equal((await svc.backgroundOf(await room({ theme: "royal" }))).key, "galaxy");
  await assert.rejects(svc.updateTheme("galaxy", { isActive: false }), /default theme/);
  await assert.rejects(svc.removeTheme("galaxy"), /default theme/);
});

test("the owner's theme or picture, and the admin's fixed theme on one room", async () => {
  const mine = await room({ theme: "lake" });
  assert.deepEqual(await svc.backgroundOf(mine), { image: "storage/themes/lake.jpg", key: "lake", source: "owner", locked: false });
  const pic = await room({ theme: "custom", themeImage: "storage/mine.jpg" });
  assert.equal((await svc.backgroundOf(pic)).image, "storage/mine.jpg");

  //admin: a theme from the library, then a picture of its own; the owner cannot change it
  const set = await svc.setRoom({ roomId: mine.roomId, key: "galaxy", by: "admin@test" });
  assert.deepEqual([set.background.source, set.background.locked, set.background.image], ["admin", true, "storage/themes/galaxy.jpg"]);
  await svc.setRoom({ roomId: String(mine._id), image: "storage/fixed.jpg", by: "admin@test" });
  const fixed = await VoiceRoom.findById(mine._id).lean();
  assert.deepEqual([fixed.adminTheme, fixed.adminThemeImage, fixed.adminThemeBy], ["custom", "storage/fixed.jpg", "admin@test"]);
  assert.equal((await svc.backgroundOf(fixed)).image, "storage/fixed.jpg");
  await assert.rejects(svc.setRoom({ roomId: mine.roomId, key: "nope" }), /turned on/);
  await assert.rejects(svc.setRoom({ roomId: "000", key: "lake" }), /Room not found/);

  //back to the owner's choice
  const cleared = await svc.clearRoom(mine.roomId);
  assert.deepEqual([cleared.background.source, cleared.background.key], ["owner", "lake"]);
  await assert.rejects(svc.clearRoom(mine.roomId), /no admin theme/);

  const list = await svc.rooms({ q: mine.roomId });
  assert.equal(list.total, 1);
  assert.equal(list.rooms[0].background.key, "lake");
});

test("library: add, turn off, delete; apply the default to every room", async () => {
  const t = await svc.addTheme({ name: "Beach", image: "storage/beach.jpg" });
  await assert.rejects(svc.addTheme({ name: "No picture" }), /background picture/);
  const r = await room({ theme: t.key });
  const locked = await room();
  await svc.setRoom({ roomId: locked.roomId, key: t.key });
  let lib = await svc.library();
  const beach = lib.themes.find((x) => x.key === t.key);
  assert.deepEqual([beach.ownerRooms, beach.adminRooms, lib.defaultKey], [1, 1, "galaxy"]);

  //turned off: rooms show the default
  await svc.updateTheme(t.key, { isActive: "false", name: "Beach 2" });
  assert.equal((await svc.backgroundOf(r)).key, "galaxy");
  await svc.updateTheme(t.key, { isActive: true });

  //deleted: the room fixed on it is freed
  const removed = await svc.removeTheme(t.key);
  assert.equal(removed.unlocked, 1);
  assert.equal((await VoiceRoom.findById(locked._id).lean()).adminTheme, "");
  assert.equal((await getConfig()).roomThemes.some((x) => x.key === t.key), false);

  //every room without an admin theme goes back to the default
  const keep = await room();
  await svc.setRoom({ roomId: keep.roomId, key: "lake" });
  const applied = await svc.applyDefaultToAll();
  assert.ok(applied.rooms >= 2);
  assert.equal((await svc.backgroundOf(await VoiceRoom.findById(r._id).lean())).source, "default");
  assert.equal((await svc.backgroundOf(await VoiceRoom.findById(keep._id).lean())).source, "admin");
  lib = await svc.library();
  assert.equal(lib.themes.find((x) => x.key === "galaxy").isDefault, true);
});
