//Admin Room list: filters, flags, revise, mic positions, gift history and clean chat, against a throwaway database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const emitted = [];
global.io = { in: (room) => ({ emit: (event, data) => emitted.push({ room, event, data }), socketsLeave() {} }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_ROOMADMIN || "mongodb://127.0.0.1:27017/dreamlive_roomadmin_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const History = require("../models/history.model");
const svc = require("../util/voiceRoom.service");
const roomAdmin = require("../util/roomAdmin.service");
const { HISTORY_TYPE } = require("../types/constant");

let n = 0;
const user = (name) => User.create({ name, uniqueId: String(30000000 + ++n), firebaseUid: `${name}-${n}` });
const room = (owner, extra = {}) =>
  VoiceRoom.create({ roomId: String(8000000 + ++n), ownerId: owner._id, name: `Room ${n}`, seatCount: 8, seats: svc.emptySeats(8), channel: `voice_${n}`, ...extra });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), VoiceRoom.init(), History.init()]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("room list: filters by name, tag, number, owner Dream ID, hidden / pinned / recommended; charm of the day", async () => {
  const owner = await user("Owner");
  const a = await room(owner, { name: "Hate Club", category: "hot" });
  const b = await room(owner, { name: "Calm", category: "music" });
  await History.create({ uniqueId: "h1", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: owner._id, voiceRoomId: a._id, userCoin: 300 });
  await History.create({ uniqueId: "h2", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: owner._id, voiceRoomId: a._id, userCoin: 50, createdAt: new Date(Date.now() - 3 * 24 * 3600 * 1000) });

  assert.deepEqual((await roomAdmin.list({ name: "hate" })).rows.map((r) => r.name), ["Hate Club"]);
  assert.equal((await roomAdmin.list({ tag: "music" })).rows[0].roomId, b.roomId);
  assert.equal((await roomAdmin.list({ roomId: a.roomId })).total, 1);
  assert.equal((await roomAdmin.list({ ownerDream: owner.uniqueId })).total, 2);
  assert.equal((await roomAdmin.list({ roomId: a.roomId })).rows[0].charmToday, 300); //older gifts are not today
  assert.deepEqual((await roomAdmin.list({})).tags.sort(), ["hot", "music"]);

  await roomAdmin.setFlag({ id: b._id, flag: "isPinned", value: true });
  await roomAdmin.setFlag({ id: a._id, flag: "isHidden", value: true });
  await roomAdmin.setFlag({ id: a._id, flag: "isRecommended", value: "true" });
  assert.equal((await roomAdmin.list({})).rows[0].roomId, b.roomId); //pinned first
  assert.equal((await roomAdmin.list({ pinned: "true" })).total, 1);
  assert.equal((await roomAdmin.list({ hide: "yes" })).rows[0].roomId, a.roomId);
  assert.equal((await roomAdmin.list({ hide: "no", recommended: "true" })).total, 0);
  assert.ok((await VoiceRoom.findById(b._id).lean()).pinnedAt);
  await assert.rejects(roomAdmin.setFlag({ id: a._id, flag: "ownerId", value: true }), /Unknown setting/);

  //ban closes the room
  await roomAdmin.setFlag({ id: b._id, flag: "isSuspended", value: true });
  const banned = await VoiceRoom.findById(b._id).lean();
  assert.deepEqual([banned.isSuspended, banned.isActive], [true, false]);
  assert.equal((await roomAdmin.list({ status: "banned" })).total, 1);
});

test("revise, mic positions, gift history and clean chat", async () => {
  const owner = await user("Rev");
  const guest = await user("Guest");
  const r = await room(owner, { announcement: "old", coverImage: "x.png" });

  const row = await roomAdmin.revise({ id: r._id, fields: { name: "  New name ", category: "Party", announcement: "Be kind", removeCover: true, password: "1234" } });
  assert.deepEqual([row.name, row.category, row.announcement, row.coverImage, row.isPasswordProtected], ["New name", "party", "Be kind", "", true]);
  assert.equal(row.passwordHash, undefined); //never sent to the panel
  await assert.rejects(roomAdmin.revise({ id: r._id, fields: { password: "ab" } }), /4 to 8 digits/);
  await assert.rejects(roomAdmin.revise({ id: r._id, fields: { name: " " } }), /cannot be empty/);
  assert.equal((await roomAdmin.revise({ id: r._id, fields: { removePassword: true } })).isPasswordProtected, false);

  //guest on seat 2: it cannot be locked; the room grows to 12 seats
  await VoiceRoom.updateOne({ _id: r._id, "seats.index": 2 }, { $set: { "seats.$.userId": guest._id } });
  const mic = await roomAdmin.micSettings({ id: r._id, seatCount: 12, lockedSeats: [1, 2, 11], micMode: "apply" });
  assert.equal(mic.seatCount, 12);
  assert.equal(mic.micMode, "apply");
  assert.deepEqual(mic.seats.filter((s) => s.isLocked).map((s) => s.index), [1, 11]);
  await assert.rejects(roomAdmin.micSettings({ id: r._id, seatCount: 9 }), /Seats must be one of/);
  const seats = await roomAdmin.seatsOf(r._id);
  assert.equal(String(seats.seats[2].user._id), String(guest._id));

  await History.create({ uniqueId: "g1", type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: guest._id, receiverUserId: owner._id, voiceRoomId: r._id, userCoin: 99, giftCount: 3, giftCoin: 33 });
  const gifts = await roomAdmin.giftHistory({ id: r._id });
  assert.deepEqual([gifts.total, gifts.totalCoins, gifts.rows[0].sender.name, gifts.rows[0].receiver.name], [1, 99, "Guest", "Rev"]);

  emitted.length = 0;
  await roomAdmin.clearChat({ id: r._id });
  assert.deepEqual(emitted.map((e) => [e.room, e.event]), [[svc.socketRoom(r._id), "voiceRoomChatCleared"]]);
});

test("country tabs: admin list (defaults first), Global = rooms of countries without a tab, room set to Global or a country", async () => {
  const RoyalConfig = require("../models/royalConfig.model");
  const rc = require("../util/roomCountry.service");
  const { clearCache } = require("../util/royalConfig");
  await RoyalConfig.deleteMany({});
  clearCache();
  assert.deepEqual((await rc.countries()).map((c) => c.key), ["india", "pakistan", "nepal", "bangladesh"]);

  assert.throws(() => rc.normalize([{ name: "India", code: "IN" }, { name: "india" }]), /twice/);
  assert.throws(() => rc.normalize([{ name: "Global" }]), /always shown/);
  const list = rc.normalize([{ name: "United Arab Emirates", code: "ae" }, { name: "India", code: "IN", flag: "🇮🇳" }]);
  assert.deepEqual(list[0], { key: "united arab emirates", name: "United Arab Emirates", code: "AE", flag: "🇦🇪" });
  await RoyalConfig.updateOne({ key: "main" }, { $set: { roomCountries: list } }, { upsert: true });
  clearCache();

  const owner = await user("CountryOwner");
  const inRoom = await room(owner, { name: "Desi", country: "india" });
  const usRoom = await room(owner, { name: "Yanks", country: "united states" });
  const noRoom = await room(owner, { name: "Nowhere", country: "" });
  const ids = (rows) => rows.map((r) => String(r._id)).sort();
  assert.deepEqual(ids((await roomAdmin.list({ country: "india", limit: 100 })).rows), [String(inRoom._id)]);
  const global = ids((await roomAdmin.list({ country: "global", limit: 100 })).rows);
  assert.ok(global.includes(String(usRoom._id)) && global.includes(String(noRoom._id)) && !global.includes(String(inRoom._id)));

  assert.equal((await roomAdmin.revise({ id: inRoom._id, fields: { country: "Global" } })).country, "");
  assert.ok(ids((await roomAdmin.list({ country: "global", limit: 100 })).rows).includes(String(inRoom._id)));
  assert.equal((await roomAdmin.revise({ id: usRoom._id, fields: { country: "United Arab Emirates" } })).country, "united arab emirates");
  assert.deepEqual(ids((await roomAdmin.list({ country: "united arab emirates", limit: 100 })).rows), [String(usRoom._id)]);
});
