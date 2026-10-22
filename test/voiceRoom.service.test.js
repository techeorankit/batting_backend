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
  assert.equal(v.giftCoins, 200);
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

test("gifts to users outside the room and to yourself are refused", async () => {
  const outsider = await makeUser("outsider", 0);
  await assert.rejects(svc.sendGift({ room, senderId: receiver._id, receiverId: outsider._id, giftId: gift._id, giftCount: 1, requestId: "o-1" }), /not in this room/);
  await assert.rejects(svc.sendGift({ room, senderId: receiver._id, receiverId: receiver._id, giftId: gift._id, giftCount: 1, requestId: "o-2" }), /yourself/);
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
