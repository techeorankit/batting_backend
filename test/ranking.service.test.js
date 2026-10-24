//Rankings against a throwaway local database.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.io = { in: () => ({ emit() {} }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_RANKING || "mongodb://127.0.0.1:27017/dreamlive_ranking_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const Host = require("../models/host.model");
const History = require("../models/history.model");
const VoiceRoom = require("../models/voiceRoom.model");
const GameSpin = require("../models/gameSpin.model");
const CpRelation = require("../models/cpRelation.model");
const ranking = require("../util/ranking.service");
const { HISTORY_TYPE } = require("../types/constant");

const DAY = 24 * 3600 * 1000;
let n = 0;
const user = (name, extra = {}) => User.create({ name, uniqueId: `${name}-${++n}`, firebaseUid: `${name}-${n}`, ...extra });
const hist = (doc) => History.create({ uniqueId: `H-${++n}`, date: "", ...doc });

let a, b, c, blocked, hostUser, room;

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), History.init()]);
  [a, b, c, blocked, hostUser] = await Promise.all([
    user("Asha", { nobilityLevel: 3, nobilityName: "Duke", wealth: 10 }),
    user("Bilal", { nobilityLevel: 5, nobilityName: "Emperor", wealth: 5 }),
    user("Chirag"),
    user("Blocked", { isBlock: true, nobilityLevel: 4 }),
    user("HostUser"),
  ]);
  const host = await Host.create({ userId: hostUser._id, name: "HostUser", uniqueId: `host-${++n}`, status: 2 });
  room = await VoiceRoom.create({ roomId: "5550001", ownerId: c._id, name: "Big Room", seatCount: 8, channel: "voice_5550001", seats: [] });
  const old = new Date(Date.now() - 40 * DAY);

  await Promise.all([
    //rich: Asha 300 today, Bilal 500 today, Chirag 9999 forty days ago, blocked 9000 today
    hist({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: a._id, receiverUserId: c._id, voiceRoomId: room._id, userCoin: 300 }),
    hist({ type: HISTORY_TYPE.GIFT_IN_CHAT, userId: b._id, hostId: host._id, userCoin: 500 }),
    hist({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: c._id, receiverUserId: a._id, voiceRoomId: room._id, userCoin: 9999, createdAt: old }),
    hist({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: blocked._id, receiverUserId: a._id, voiceRoomId: room._id, userCoin: 9000 }),
    //wheel: Asha wins 50 and 1000, Bilal 200
    hist({ type: HISTORY_TYPE.LUCKY_WHEEL, userId: a._id, userCoin: 50 }),
    hist({ type: HISTORY_TYPE.LUCKY_WHEEL, userId: a._id, userCoin: 1000 }),
    hist({ type: HISTORY_TYPE.LUCKY_WHEEL, userId: b._id, userCoin: 200 }),
    //recharge
    hist({ type: HISTORY_TYPE.COIN_PLAN_PURCHASE, userId: c._id, userCoin: 7000 }),
    hist({ type: HISTORY_TYPE.COIN_PLAN_PURCHASE, userId: b._id, userCoin: 1200 }),
    GameSpin.create({ userId: b._id, day: new Date().toISOString().slice(0, 10), spins: 5, coinsWon: 200 }),
    CpRelation.create({ inviterId: a._id, inviteeId: b._id, status: "active", points: 800 }),
  ]);
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test.beforeEach(() => ranking.clearCache());

test("rich counts gifts sent in the period and skips blocked users", async () => {
  const daily = await ranking.board({ type: "rich", period: "daily" });
  assert.deepEqual(daily.data.map((r) => [r.user.name, r.score]), [["Bilal", 500], ["Asha", 300]]);
  assert.equal(daily.data[0].rank, 1);
  const monthly = await ranking.board({ type: "rich", period: "monthly" });
  assert.ok(!monthly.data.some((r) => r.user.name === "Chirag"), "40 days ago is outside this month");
});

test("charm adds room gifts and gifts to a host's account", async () => {
  const { data } = await ranking.board({ type: "charm", period: "daily" });
  const scores = Object.fromEntries(data.map((r) => [r.user.name, r.score]));
  assert.equal(scores.HostUser, 500);
  assert.equal(scores.Chirag, 300);
  assert.equal(scores.Asha, 9000, "a gift from a blocked sender still counts for the receiver");
});

test("room ranks rooms by gifts received with their owner", async () => {
  const { data } = await ranking.board({ type: "room", period: "daily" });
  assert.equal(data[0].room.name, "Big Room");
  assert.equal(data[0].user.name, "Chirag");
  assert.equal(data[0].score, 9300);
});

test("lucky ranks the best single win and returns lucky stars", async () => {
  const board = await ranking.board({ type: "lucky", period: "weekly" });
  assert.deepEqual(board.data.map((r) => [r.user.name, r.score]), [["Asha", 1000], ["Bilal", 200]]);
  assert.equal(board.luckyStar.mostSpins[0].user.name, "Bilal");
  const play = await ranking.board({ type: "play", period: "weekly" });
  assert.equal(play.data[0].score, 1050, "roll of honour sums every win");
});

test("recharge ranks by coins bought but never sends the amount", async () => {
  const { data } = await ranking.board({ type: "recharge", period: "monthly" });
  assert.deepEqual(data.map((r) => r.user.name), ["Chirag", "Bilal"]);
  assert.equal(data[0].score, undefined);
});

test("noble orders by title then wealth; glamour lists couples", async () => {
  const noble = await ranking.board({ type: "noble" });
  assert.deepEqual(noble.data.map((r) => r.label), ["Emperor", "Duke"]);
  const glamour = await ranking.board({ type: "glamour" });
  assert.equal(glamour.data[0].partner.name, "Bilal");
  assert.equal(glamour.data[0].score, 800);
});

test("unknown boards are refused and periods start at local midnight", async () => {
  await assert.rejects(ranking.board({ type: "nope" }), ranking.RankingError);
  const start = ranking.periodStart("daily", new Date("2026-10-24T20:00:00Z"));
  assert.equal(start.toISOString(), "2026-10-24T18:30:00.000Z", "IST midnight of 25 Oct");
});
