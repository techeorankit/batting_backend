//Demo voice rooms (created by scripts/seedRoyalDemo.js): keeps the seeded cast on its seats and,
//only while at least one real user is in the room, plays chat lines, gift animations, entries and
//speech: a seated cast member "talks" by sending listeners a short recorded clip
//(scripts/seed-assets/voices, served from storage/seed/voices) that the app plays on that seat.
//Everything here is display only: no coins move and nothing is written except seat presence.
const fs = require("fs");
const path = require("path");
const VoiceRoom = require("../models/voiceRoom.model");
const VoiceRoomMember = require("../models/voiceRoomMember.model");
const User = require("../models/user.model");
const Gift = require("../models/gift.model");
const svc = require("./voiceRoom.service");

const LOOP_MS = 500;
const CACHE_MS = 60 * 1000;
const BACKLOG = 8;
const VOICE_SOURCE = path.join(__dirname, "..", "scripts", "seed-assets", "voices");
const VOICE_DIR = path.join(__dirname, "..", "storage", "seed", "voices");

const LINES = [
  "Hello everyone 👋", "Good evening family ❤️", "Mic pe aao koi gaana sunao 🎤", "Kya scene hai aaj? 😄", "Welcome welcome 🌹",
  "Aaj room full hai 🔥", "Host ki awaaz bahut sweet hai 🥰", "Koi Arijit ka gaana gao please", "Haha 😂😂", "Sab log follow kar lo room ko ✨",
  "Where is everyone from?", "Mumbai se hoon main 🙋", "Delhi wale haath upar 🙌", "Night owls club 🦉", "Chai pe charcha ☕",
  "Gift ke liye thank you 🙏", "Today's PK ka winner kaun? 👑", "Top supporter kaun hai aaj?", "Itna accha vibe 😍", "Main 5 min mein aata hoon",
  "Next song request: Kesariya 🎶", "Sab khana kha liye? 🍛", "Love this room 💜", "Mic 3 wale ki awaaz nahi aa rahi", "Bahut maza aa raha hai 🤩",
  "Good night sab ko 🌙", "Family join karo meri 👨‍👩‍👧", "CP banoge mere? 😜", "Aaj weekend hai party karo 🎉", "Respect to the room owner 🙏",
];

const WELCOME = ["Welcome {name} 👋", "Hi {name}, swagat hai 🌹", "{name} aa gaye 😍 welcome!", "Hello {name} ✨ mic pe aao", "Welcome to the family {name} ❤️"];
const REPLY = ["Haha sahi baat {name} 😄", "Agreed {name} 👍", "{name} 😂😂", "Haan {name}, bilkul", "Nice one {name} 🔥", "{name} aap kahan se ho?"];
const THANKS = ["Thank you {name} 🥰", "Wow {name}, thank you for the gift 🎁", "{name} you are the best 👑", "Shukriya {name} 🙏❤️"];

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const chance = (p) => Math.random() < p;
const fill = (template, name) => template.replace("{name}", name || "friend");

const state = new Map(); //roomObjectId -> { cast: [User], nextAt, talkAt, lastSpeaker, recentClips, history: [] }
let gifts = [];
let clips = { female: [], male: [] }; //manifest entries per gender
let loadedAt = 0;
let timer = null;

//publishes the bundled clips under /storage and reads their manifest; rooms stay silent without it
const loadVoices = () => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(VOICE_SOURCE, "manifest.json"), "utf8"));
    fs.mkdirSync(VOICE_DIR, { recursive: true });
    for (const c of manifest) {
      const target = path.join(VOICE_DIR, c.file);
      const source = path.join(VOICE_SOURCE, c.file);
      //copy new clips and ones that were regenerated since the last start
      if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size) fs.copyFileSync(source, target);
    }
    clips = { female: manifest.filter((c) => c.gender === "female"), male: manifest.filter((c) => c.gender === "male") };
  } catch (error) {
    console.error("voice demo clips unavailable:", error?.message);
  }
};

//the same person always has the same voice
const personaOf = (userId) => [...String(userId)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 4;

const loadCast = async () => {
  const rooms = await VoiceRoom.find({ isDemo: true, isActive: true, isSuspended: false }).select("_id +demoCast").lean();
  const ids = [...new Set(rooms.flatMap((r) => (r.demoCast || []).map((c) => String(c.userId))))];
  const users = await User.find({ _id: { $in: ids }, isBlock: false }).select("_id name image gender perks nobilityName svipLevel displayRoles equipped").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));

  const live = new Set();
  for (const room of rooms) {
    const key = String(room._id);
    live.add(key);
    const cast = (room.demoCast || []).map((c) => byId.get(String(c.userId))).filter(Boolean);
    const prev = state.get(key);
    state.set(key, {
      cast,
      nextAt: prev?.nextAt || Date.now() + rand(3000, 8000),
      talkAt: prev?.talkAt || Date.now() + rand(1500, 4000),
      lastSpeaker: prev?.lastSpeaker || null,
      recentClips: prev?.recentClips || [],
      history: prev?.history || [],
    });
  }
  for (const key of state.keys()) if (!live.has(key)) state.delete(key);

  gifts = await Gift.find({ isDelete: false, coin: { $lte: 2000 } }).select("_id title coin image type svgaImage").lean();
  loadedAt = Date.now();
};

const remember = (roomKey, message) => {
  const s = state.get(roomKey);
  if (!s) return;
  s.history.push(message);
  if (s.history.length > BACKLOG) s.history.shift();
};

const say = (roomKey, user, text) => {
  const message = { type: "text", text, user: svc.publicLook(user), at: Date.now() };
  remember(roomKey, message);
  io.in(svc.socketRoom(roomKey)).emit("voiceRoomMessage", message);
};

//puts every demo room's cast back on its seats (presence is wiped on startup)
const restore = async () => {
  const rooms = await VoiceRoom.find({ isDemo: true, isActive: true, isSuspended: false }).select("_id seats seatCount +demoCast");
  for (const room of rooms) {
    const cast = room.demoCast || [];
    if (!cast.length) continue;
    const uids = new Map(cast.map((c) => [String(c.userId), svc.randomAgoraUid()]));
    for (const seat of room.seats) {
      const holder = cast.find((c) => c.seatIndex === seat.index);
      seat.userId = holder ? holder.userId : null;
      seat.agoraUid = holder ? uids.get(String(holder.userId)) : 0;
      seat.isMuted = false;
      seat.isSelfMuted = holder ? Math.random() < 0.3 : false;
    }
    await room.save();
    await VoiceRoomMember.bulkWrite(
      cast.map((c, i) => ({
        updateOne: {
          filter: { roomId: room._id, userId: c.userId },
          update: { $setOnInsert: { agoraUid: uids.get(String(c.userId)), joinedAt: new Date(Date.now() - (cast.length - i) * 60000), socketId: "" } },
          upsert: true,
        },
      })),
    );
    await svc.refreshParticipantCount(room._id);
  }
  if (rooms.length) console.log(`Demo voice rooms ready: ${rooms.length}`);
};

const listeners = async (roomKey) => (await io.in(svc.socketRoom(roomKey)).fetchSockets()).length;

const playOne = async (roomKey, s) => {
  if (!s.cast.length) return;
  const roll = Math.random();
  const user = pick(s.cast);

  if (roll < 0.14 && gifts.length && s.cast.length > 1) {
    const receiver = pick(s.cast.filter((u) => u !== user));
    const gift = pick(gifts);
    const giftCount = gift.coin <= 50 ? pick([1, 1, 5, 10, 99]) : pick([1, 1, 2]);
    io.in(svc.socketRoom(roomKey)).emit("voiceRoomGift", {
      sender: { _id: user._id, name: user.name, image: user.image },
      receiver: { _id: receiver._id, name: receiver.name, image: receiver.image },
      gift,
      giftCount,
      totalCoin: gift.coin * giftCount,
      at: Date.now(),
    });
    setTimeout(() => say(roomKey, receiver, fill(pick(THANKS), user.name)), rand(1500, 3500));
    return;
  }

  if (roll < 0.22) {
    const look = svc.publicLook(user);
    const message = { type: "join", user: look, at: Date.now() };
    remember(roomKey, message);
    io.in(svc.socketRoom(roomKey)).emit("voiceRoomMessage", message);
    if (look.entry || look.vehicle || look.nobilityName || look.perks.includes("entry_effect")) io.in(svc.socketRoom(roomKey)).emit("voiceRoomEntry", { user: look, at: Date.now() });
    return;
  }

  say(roomKey, user, pick(LINES));
};

//one seated, unmuted cast member says a line; returns how long it lasts (0 when nobody can talk)
const talkOne = async (roomKey, s) => {
  const room = await VoiceRoom.findById(roomKey).select("seats").lean();
  if (!room) return 0;
  const byId = new Map(s.cast.map((u) => [String(u._id), u]));
  const speakers = room.seats.filter((seat) => seat.userId && byId.has(String(seat.userId)) && !seat.isMuted && !seat.isSelfMuted);
  if (!speakers.length) return 0;

  //conversations bounce between people: avoid the same voice twice in a row when someone else can answer
  const others = speakers.filter((seat) => String(seat.userId) !== s.lastSpeaker);
  const seat = pick(others.length ? others : speakers);
  const user = byId.get(String(seat.userId));
  const gender = user.gender === "female" ? "female" : "male";
  const persona = personaOf(user._id);
  const lines = clips[gender].filter((c) => c.persona === persona && (c.kind || "line") === "line");
  const options = lines.filter((c) => !s.recentClips.includes(c.line + gender));
  const clip = pick(options.length ? options : lines);
  if (!clip) return 0;

  s.lastSpeaker = String(user._id);
  s.recentClips.push(clip.line + gender);
  if (s.recentClips.length > 12) s.recentClips.shift();
  speak(roomKey, user, seat, clip, "main");

  //someone else reacts ("haan haan", "hahaha") over the end of the line or right after it, like a real group
  const listenersOnMic = speakers.filter((other) => String(other.userId) !== String(user._id));
  if (listenersOnMic.length && chance(0.5)) {
    const other = pick(listenersOnMic);
    const otherUser = byId.get(String(other.userId));
    const otherGender = otherUser.gender === "female" ? "female" : "male";
    const reaction = pick(clips[otherGender].filter((c) => c.kind === "react" && c.persona === personaOf(otherUser._id)));
    if (reaction) setTimeout(() => speak(roomKey, otherUser, other, reaction, "react"), Math.round(clip.ms * (0.6 + Math.random() * 0.45)));
  }
  return clip.ms;
};

const speak = (roomKey, user, seat, clip, layer) =>
  io.in(svc.socketRoom(roomKey)).emit("voiceRoomDemoVoice", {
    userId: user._id,
    agoraUid: seat.agoraUid,
    seatIndex: seat.index,
    url: `storage/seed/voices/${clip.file}`,
    durationMs: clip.ms,
    layer, //"main" line or a short "react" that may overlap it
    at: Date.now(),
  });

const loop = async () => {
  if (Date.now() - loadedAt > CACHE_MS) await loadCast();
  const now = Date.now();
  for (const [roomKey, s] of state) {
    if (now < s.nextAt && now < s.talkAt) continue;
    if ((await listeners(roomKey)) === 0) {
      s.nextAt = now + rand(4000, 11000);
      s.talkAt = now + rand(1500, 4000);
      continue;
    }
    if (now >= s.nextAt) {
      s.nextAt = now + rand(4000, 11000);
      await playOne(roomKey, s);
    }
    if (now >= s.talkAt) {
      const ms = clips.female.length || clips.male.length ? await talkOne(roomKey, s) : 0;
      //quick back-and-forth most of the time, with the odd quiet moment
      s.talkAt = now + ms + (chance(0.75) ? rand(500, 2200) : rand(4000, 9000));
    }
  }
};

const start = async () => {
  loadVoices();
  await restore();
  await loadCast();
  if (!timer) {
    timer = setInterval(() => loop().catch((e) => console.error("voice demo loop", e?.message)), LOOP_MS);
    timer.unref?.();
  }
};

//recent chat for someone who just joined, plus a welcome from the cast
const backlog = async (socket, roomObjectId) => {
  const roomKey = String(roomObjectId);
  if (!state.has(roomKey)) await loadCast();
  const s = state.get(roomKey);
  if (!s || !s.cast.length) return;

  if (s.history.length < 4) {
    const now = Date.now();
    for (let i = 5; i >= 1; i--) s.history.push({ type: "text", text: pick(LINES), user: svc.publicLook(pick(s.cast)), at: now - i * rand(20000, 50000) });
    s.history = s.history.sort((a, b) => a.at - b.at).slice(-BACKLOG);
  }
  for (const message of s.history) socket.emit("voiceRoomMessage", message);

  const name = socket.data.voice?.name;
  setTimeout(() => say(roomKey, pick(s.cast), fill(pick(WELCOME), name)), rand(1500, 3000));
};

//a real user talked or sent a gift in a demo room: someone from the cast answers now and then
const react = (roomObjectId, kind, name, receiverId) => {
  const s = state.get(String(roomObjectId));
  if (!s || !s.cast.length) return;
  if (kind === "message" && Math.random() > 0.45) return;
  const speaker = (receiverId && s.cast.find((u) => String(u._id) === String(receiverId))) || pick(s.cast);
  setTimeout(() => say(String(roomObjectId), speaker, fill(pick(kind === "gift" ? THANKS : REPLY), name)), rand(1500, 4000));
};

module.exports = { start, restore, backlog, react };
