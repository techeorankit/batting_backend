//Integration tests for voice room coin and seat safety. Runs against a throwaway local database:
//  TEST_MONGO_URL=mongodb://127.0.0.1:27017/dreamlive_voice_test npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const emitted = [];
const fakeChannel = { emit: (event, payload) => emitted.push({ event, payload }), socketsLeave: () => {} };
global.io = { in: () => fakeChannel, to: () => fakeChannel };
global.settingJSON = { adminCommissionRate: 10, agoraAppId: "", agoraAppCertificate: "" };

const url = process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/dreamlive_voice_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: TEST_MONGO_URL must point to a test database");

const User = require("../models/user.model");
const Gift = require("../models/gift.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const svc = require("../util/voiceRoom.service");

let sender, receiver, other, gift, room;

const makeUser = (name, coin) => User.create({ name, coin, uniqueId: `${name}-${Date.now()}`, firebaseUid: `${name}-${Math.random()}` });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init(), VoiceRoom.init(), VoiceRoomMember.init()]);

  [sender, receiver, other] = await Promise.all([makeUser("sender", 1000), makeUser("receiver", 0), makeUser("other", 0)]);
  gift = await Gift.create({ title: "Rose", coin: 100, image: "rose.png", type: 1, isDelete: false });
  room = await VoiceRoom.create({ roomId: "1234567", ownerId: sender._id, name: "Test", seatCount: 8, seats: svc.emptySeats(8), channel: "voice_1234567" });
  await VoiceRoomMember.create([
    { roomId: room._id, userId: sender._id, agoraUid: 1001 },
    { roomId: room._id, userId: receiver._id, agoraUid: 1002 },
    { roomId: room._id, userId: other._id, agoraUid: 1003 },
  ]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("gift deducts the sender and credits charm/wealth/popularity", async () => {
  const result = await svc.sendGift({ room, senderId: sender._id, receiverId: receiver._id, giftId: gift._id, giftCount: 2, requestId: "r-1" });
  assert.equal(result.totalCoin, 200);
  assert.equal(result.senderCoin, 800);

  const [s, r, v] = await Promise.all([User.findById(sender._id).lean(), User.findById(receiver._id).lean(), VoiceRoom.findById(room._id).lean()]);
  assert.equal(s.coin, 800);
  assert.equal(s.wealth, 200);
  assert.equal(r.charm, 200);
  assert.equal(r.crystals, 200); //1 gift coin = 1 crystal, right away
  assert.equal(v.giftCoins, 200);
  const CrystalLog = require("../models/crystalLog.model");
  const log = await CrystalLog.findOne({ userId: receiver._id, type: "gift" }).lean();
  assert.deepEqual([log.crystals, log.balance, log.coins, String(log.otherUserId)], [200, 200, 200, String(sender._id)]);
});

test("a retried request with the same requestId is charged once", async () => {
  const again = await svc.sendGift({ room, senderId: sender._id, receiverId: receiver._id, giftId: gift._id, giftCount: 2, requestId: "r-1" });
  assert.equal(again.duplicate, true);
  assert.equal((await User.findById(sender._id).lean()).coin, 800);
  assert.equal(await History.countDocuments({ userId: sender._id, requestId: "r-1" }), 1);
});

test("insufficient balance is rejected and nothing is recorded", async () => {
  await assert.rejects(
    svc.sendGift({ room, senderId: sender._id, receiverId: receiver._id, giftId: gift._id, giftCount: 50, requestId: "r-big" }),
    /enough coins/,
  );
  assert.equal((await User.findById(sender._id).lean()).coin, 800);
  assert.equal(await History.countDocuments({ requestId: "r-big" }), 0);
});

test("concurrent gifts can never overdraw the balance", async () => {
  //800 coins left, 12 parallel gifts of 100 → at most 8 succeed
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, (_, i) => svc.sendGift({ room, senderId: sender._id, receiverId: receiver._id, giftId: gift._id, giftCount: 1, requestId: `c-${i}` })),
  );
  const ok = results.filter((r) => r.status === "fulfilled").length;
  const balance = (await User.findById(sender._id).lean()).coin;
  assert.equal(ok, 8);
  assert.equal(balance, 0);
  assert.equal(await History.countDocuments({ requestId: /^c-/ }), 8);
});

test("gifts to users outside the room are refused", async () => {
  const outsider = await makeUser("outsider", 0);
  await assert.rejects(svc.sendGift({ room, senderId: receiver._id, receiverId: outsider._id, giftId: gift._id, giftCount: 1, requestId: "o-1" }), /not in this room/);

});

test("self gifts charge coins without diamond rewards", async () => {
  await User.updateOne({ _id: receiver._id }, { $set: { coin: 200 } });
  const before = await User.findById(receiver._id).lean();
  await svc.sendGift({ room, senderId: receiver._id, receiverId: receiver._id, giftId: gift._id, giftCount: 1, requestId: "self-1" });
  const after = await User.findById(receiver._id).lean();
  assert.equal(after.coin, 100);
  assert.equal(after.diamonds || 0, before.diamonds || 0);
  assert.equal(after.crystals - before.crystals, 100); //a gift to myself still shows as crystals
});

test("room search finds the owner's displayed profile ID", async () => {
  const controller = require("../controllers/client/voiceRoom.controller");
  const search = async (id) => {
    let payload;
    await controller.listVoiceRooms({ query: { search: id } }, { status() { return this; }, json(data) { payload = data; return data; } });
    return payload.data;
  };
  assert.ok((await search(sender.uniqueId)).some((r) => String(r._id) === String(room._id)));
  await User.updateOne({ _id: sender._id }, { $set: { specialId: "7777777" } });
  assert.ok((await search("7777777")).some((r) => String(r._id) === String(room._id)));
  assert.ok(!(await search(sender.uniqueId)).some((r) => String(r._id) === String(room._id)));
  await User.updateOne({ _id: sender._id }, { $set: { specialId: "" } });
});

test("two users racing for one seat: exactly one wins", async () => {
  const [a, b] = await Promise.all([svc.takeSeat(room._id, receiver._id, 1002, 3), svc.takeSeat(room._id, other._id, 1003, 3)]);
  assert.equal([a, b].filter(Boolean).length, 1);
  const seat = (await VoiceRoom.findById(room._id).lean()).seats[3];
  assert.ok(seat.userId);
});

test("taking a new seat frees the old one; locked seats cannot be taken", async () => {
  await svc.takeSeat(room._id, sender._id, 1001, 0);
  await svc.takeSeat(room._id, sender._id, 1001, 1);
  let seats = (await VoiceRoom.findById(room._id).lean()).seats;
  assert.equal(seats[0].userId, null);
  assert.equal(String(seats[1].userId), String(sender._id));

  await VoiceRoom.updateOne({ _id: room._id, "seats.index": 5 }, { $set: { "seats.$.isLocked": true } });
  assert.equal(await svc.takeSeat(room._id, sender._id, 1001, 5), false);
});

test("leaving clears the seat and the participant count", async () => {
  await svc.leaveRoom(room._id, sender._id);
  const v = await VoiceRoom.findById(room._id).lean();
  assert.ok(!v.seats.some((s) => String(s.userId) === String(sender._id)));
  assert.equal(v.participantCount, 2);
  assert.ok(emitted.some((e) => e.event === "voiceRoomState"));
});

test("room passwords are hashed and verified", () => {
  const stored = svc.hashPassword("secret");
  assert.notEqual(stored, "secret");
  assert.equal(svc.verifyPassword("secret", stored), true);
  assert.equal(svc.verifyPassword("wrong", stored), false);
});

test("a video live ends with a summary when its broadcaster leaves; viewers leaving do not end it", async () => {
  const live = await VoiceRoom.create({
    roomId: "7654321", ownerId: other._id, name: "Live", mode: "video", seatCount: 8, seats: svc.emptySeats(8), channel: "live_7654321",
    liveStartedAt: new Date(Date.now() - 90 * 1000), giftCoins: 500,
  });
  await VoiceRoomMember.create([
    { roomId: live._id, userId: other._id, agoraUid: 2001 },
    { roomId: live._id, userId: receiver._id, agoraUid: 2002 },
  ]);
  await svc.takeSeat(live._id, other._id, 2001, 0);
  await svc.refreshParticipantCount(live._id);

  emitted.length = 0;
  await svc.leaveRoom(live._id, receiver._id);
  assert.equal((await VoiceRoom.findById(live._id).lean()).isActive, true);
  assert.equal(emitted.some((e) => e.event === "voiceRoomClosed"), false);

  await svc.leaveRoom(live._id, other._id);
  const after = await VoiceRoom.findById(live._id).lean();
  assert.equal(after.isActive, false);
  assert.equal(after.peakViewers, 2);
  const closed = emitted.find((e) => e.event === "voiceRoomClosed");
  assert.ok(closed, "voiceRoomClosed was emitted");
  assert.equal(closed.payload.summary.giftCoins, 500);
  assert.equal(closed.payload.summary.peakViewers, 2);
  assert.ok(closed.payload.summary.durationSec >= 89);
});

test("closing an audio room sends no live summary", async () => {
  emitted.length = 0;
  await svc.closeRoom(room._id, "bye");
  const closed = emitted.find((e) => e.event === "voiceRoomClosed");
  assert.equal(closed.payload.summary, undefined);
});

test("starting and restarting a live creates the broadcaster seat plus the admin's guest seats", async () => {
  const owner = await makeUser("live-four", 0);
  const ctrl = require("../controllers/client/voiceRoom.controller");
  const saved = global.settingJSON;
  const start = async (expected) => {
    let body;
    await ctrl.startLive({ user: { userId: owner._id }, body: { title: "Live test" } }, { status() { return this; }, json(value) { body = value; return value; } });
    assert.equal(body.status, true);
    assert.equal(body.data.seatCount, expected);
    assert.equal(body.data.seats.length, expected);
  };
  try {
    global.settingJSON = { ...(saved || {}), liveGuestSeats: undefined };
    await start(5); //default: 4 guests + the broadcaster
    let duplicate;
    await ctrl.startLive({ user: { userId: owner._id }, body: { title: "Another live" } }, { status() { return this; }, json(value) { duplicate = value; return value; } });
    assert.equal(duplicate.status, true);
    const current = await VoiceRoom.findOne({ ownerId: owner._id, mode: "video", isActive: true });
    assert.equal(current.name, "Live test");
    await svc.closeRoom(current._id);
    global.settingJSON = { ...(saved || {}), liveGuestSeats: 2 };
    await start(3);
    const reopened = await VoiceRoom.findOne({ ownerId: owner._id, mode: "video", isActive: true });
    assert.equal(String(reopened._id), String(current._id));
    assert.equal(reopened.roomId, current.roomId);
    assert.equal(await VoiceRoom.countDocuments({ ownerId: owner._id, mode: "video" }), 1);
  } finally {
    global.settingJSON = saved;
  }
});

test("searchAll finds people, party rooms and lives by ID or name as the user types", async () => {
  const ctrl = require("../controllers/client/voiceRoom.controller");
  const host = await User.create({ name: "Zephyr Searchhost", uniqueId: "77123401", firebaseUid: `zs-${Math.random()}` });
  const party = await VoiceRoom.create({ roomId: "55667701", ownerId: host._id, name: "Quiet Lounge", channel: "voice_55667701", isActive: true });
  let live;
  await ctrl.startLive({ user: { userId: host._id }, body: { title: "Zephyr on camera" } }, { status() { return this; }, json(v) { live = v; return v; } });
  const search = async (q, type) => {
    let body;
    await ctrl.searchAll({ user: { userId: sender._id }, query: { q, ...(type ? { type } : {}) } }, { status() { return this; }, json(v) { body = v; return v; } });
    assert.equal(body.status, true);
    return body.data;
  };

  const byUserId = await search("771234");
  assert.equal(byUserId.users[0].shownId, "77123401");
  assert.equal(byUserId.users[0].liveRoomId, String(live.data._id));
  assert.ok(byUserId.partyRooms.some((r) => r.roomId === "55667701"), "owner ID finds their party room");
  assert.ok(byUserId.liveRooms.some((r) => String(r._id) === String(live.data._id)), "owner ID finds their live");

  const byRoomId = await search("55667701");
  assert.equal(byRoomId.partyRooms[0].roomId, "55667701");
  assert.equal(byRoomId.liveRooms.length, 0);

  const byName = await search("zephyr", "live");
  assert.equal(byName.users.length, 0);
  assert.equal(byName.partyRooms.length, 0);
  assert.ok(byName.liveRooms.length >= 1);

  assert.deepEqual((await search("   ")).users, []);
  assert.equal((await search("lounge", "party")).partyRooms[0].name, "Quiet Lounge");
  await VoiceRoom.deleteMany({ _id: { $in: [party._id, live.data._id] } });
});

test("searchAll traces a person: the room they are in, their seat and role, their own room; rooms list who sits where; pages", async () => {
  const ctrl = require("../controllers/client/voiceRoom.controller");
  const owner = await User.create({ name: "Trace Owner", uniqueId: "88990001", firebaseUid: `to-${Math.random()}` });
  const guest = await User.create({ name: "Trace Guest", uniqueId: "88990002", firebaseUid: `tg-${Math.random()}` });
  const listener = await User.create({ name: "Trace Listener", uniqueId: "88990003", firebaseUid: `tl-${Math.random()}` });
  const seats = Array.from({ length: 8 }, (_, index) => ({ index, userId: null, agoraUid: 0, isLocked: false, isMuted: false, isSelfMuted: false }));
  seats[0].userId = owner._id;
  seats[2].userId = guest._id;
  const room = await VoiceRoom.create({ roomId: "33445501", ownerId: owner._id, admins: [guest._id], name: "Trace Room", channel: "voice_33445501", isActive: true, seats, participantCount: 3 });
  await VoiceRoomMember.create([
    { roomId: room._id, userId: owner._id, agoraUid: 9101 },
    { roomId: room._id, userId: guest._id, agoraUid: 9102 },
    { roomId: room._id, userId: listener._id, agoraUid: 9103 },
  ]);
  const search = async (query) => {
    let body;
    await ctrl.searchAll({ user: { userId: sender._id }, query }, { status() { return this; }, json(v) { body = v; return v; } });
    assert.equal(body.status, true);
    return body.data;
  };

  const g = (await search({ q: "88990002" })).users[0];
  assert.equal(g.shownId, "88990002");
  assert.equal(g.trace.current[0].roomId, "33445501");
  assert.equal(g.trace.current[0].status, "seated");
  assert.equal(g.trace.current[0].seatNumber, 3);
  assert.equal(g.trace.current[0].role, "admin");
  assert.equal(g.trace.current[0].owner.shownId, "88990001");

  const l = (await search({ q: "88990003", type: "users" })).users[0];
  assert.equal(l.trace.current[0].status, "listening");
  assert.equal(l.trace.current[0].seatIndex, -1);

  const o = (await search({ q: "88990001" })).users[0];
  assert.equal(o.trace.ownRoom.roomId, "33445501");
  assert.equal(o.trace.current[0].role, "owner");

  const r = (await search({ q: "33445501", type: "party" })).partyRooms[0];
  assert.deepEqual(r.seated.map((s) => [s.seatNumber, s.user.shownId, s.role]), [[1, "88990001", "owner"], [3, "88990002", "admin"]]);
  assert.equal(r.seats, undefined);

  //a seated person's ID also finds the room they sit in
  assert.ok((await search({ q: "88990002", type: "party" })).partyRooms.some((x) => x.roomId === "33445501"));

  //paging over the whole list
  const p1 = await search({ q: "8899000", type: "users", limit: 2, start: 1 });
  const p2 = await search({ q: "8899000", type: "users", limit: 2, start: 2 });
  assert.equal(p1.totals.users, 3);
  assert.equal(p1.users.length, 2);
  assert.equal(p1.hasMore.users, true);
  assert.equal(p2.users.length, 1);
  assert.equal(p2.hasMore.users, false);

  await VoiceRoomMember.deleteMany({ roomId: room._id });
  await VoiceRoom.deleteOne({ _id: room._id });
});

test("concurrent starts allow only one live per account", async () => {
  const owner = await makeUser("live-concurrent", 0);
  const ctrl = require("../controllers/client/voiceRoom.controller");
  const start = async () => { let result; await ctrl.startLive({ user: { userId: owner._id }, body: { title: "Concurrent" } }, { status() { return this; }, json(value) { result = value; return value; } }); return result; };
  const results = await Promise.all([start(), start()]);
  assert.equal(results.filter(x => x.status).length, 2);
  assert.equal(String(results[0].data._id), String(results[1].data._id));
  assert.equal(await VoiceRoom.countDocuments({ ownerId: owner._id, mode: "video", isActive: true }), 1);
});

test("All: one gift to each member; a short balance sends nothing; a retry sends nothing twice", async () => {
  const [rich, a, b] = await Promise.all([makeUser("rich", 250), makeUser("all-a", 0), makeUser("all-b", 0)]);
  await VoiceRoomMember.create([rich, a, b].map((u, i) => ({ roomId: room._id, userId: u._id, agoraUid: 2001 + i })));
  const everyone = [rich, a, b].map((u) => String(u._id));
  //3 x 100 coins needed, only 250
  await assert.rejects(svc.sendGiftToMany({ room, senderId: rich._id, receiverIds: everyone, giftId: gift._id, giftCount: 1, requestId: "all-1" }), /need 300 coins/);
  assert.equal((await User.findById(rich._id).lean()).coin, 250);

  await User.updateOne({ _id: rich._id }, { $set: { coin: 1000 } });
  const out = await svc.sendGiftToMany({ room, senderId: rich._id, receiverIds: [...everyone, String(a._id)], giftId: gift._id, giftCount: 1, requestId: "all-2" });
  assert.deepEqual([out.results.length, out.senderCoin, out.error], [3, 700, null]);
  const [ua, ub] = await Promise.all([a, b].map((u) => User.findById(u._id).lean()));
  assert.deepEqual([ua.charm, ub.charm, ua.crystals, ub.crystals], [100, 100, 100, 100]);

  const again = await svc.sendGiftToMany({ room, senderId: rich._id, receiverIds: everyone, giftId: gift._id, giftCount: 1, requestId: "all-2" });
  assert.deepEqual([again.results.length, again.senderCoin], [0, 700]);
});
