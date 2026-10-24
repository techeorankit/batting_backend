/**
 * Royal demo data: Mall, SVIP / Nobility, roles, medals, rankings, live voice rooms, moments,
 * families, CP couples, announcements and BD applications, so every royal screen has content.
 *
 *   node scripts/seedRoyalDemo.js           insert (refuses to run twice)
 *   node scripts/seedRoyalDemo.js --extras  then: coin history, lucky wheel, BD agencies, staff roles, audit log, complaints
 *   node scripts/seedRoyalDemo.js --real    fill every Me / profile option for real accounts (new accounts only)
 *   node scripts/seedRoyalDemo.js --today   today's gifts, wheel wins and demo recharges for the Daily rankings
 *   node scripts/seedRoyalDemo.js --reset   remove everything this script inserted and undo its changes
 *
 * People come from scripts/seedDemoData.js when that seed exists (they already have photos, chats and
 * calls); otherwise this script creates its own. Real (non-seeded) accounts get followers, profile
 * visitors, a CP invitation, a few Mall items in their bag and chats from hosts, so they can test.
 * Voice rooms are marked isDemo: util/voiceRoomDemo.js seats the cast after every restart and plays
 * chat / gifts / entries while a real user listens. Restart the backend after seeding or resetting.
 * Every inserted _id is recorded in seed_meta ("royal-demo-seed"), so --reset removes only that.
 */
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const { validateEnv } = require("../config/env");
validateEnv();

const mongoose = require("mongoose");

const Admin = require("../models/admin.model");
const Announcement = require("../models/announcement.model");
const BdApplication = require("../models/bdApplication.model");
const Chat = require("../models/chat.model");
const ChatTopic = require("../models/chatTopic.model");
const CpRelation = require("../models/cpRelation.model");
const Family = require("../models/family.model");
const FamilyApplication = require("../models/familyApplication.model");
const FamilyMember = require("../models/familyMember.model");
const History = require("../models/history.model");
const Host = require("../models/host.model");
const Inventory = require("../models/inventory.model");
const Medal = require("../models/medal.model");
const MembershipTier = require("../models/membershipTier.model");
const Moment = require("../models/moment.model");
const MomentComment = require("../models/momentComment.model");
const MomentLike = require("../models/momentLike.model");
const Notification = require("../models/notification.model");
const ProfileVisit = require("../models/profileVisit.model");
const StoreItem = require("../models/storeItem.model");
const User = require("../models/user.model");
const UserFollow = require("../models/userFollow.model");
const UserMedal = require("../models/userMedal.model");
const UserMembership = require("../models/userMembership.model");
const UserRole = require("../models/userRole.model");
const VoiceRoom = require("../models/voiceRoom.model");

const { syncUser: syncMembership } = require("../util/membership.service");
const { syncUserRoles } = require("../util/role.service");
const { syncEquipped } = require("../util/store.service");
const { HISTORY_TYPE } = require("../types/constant");

const ROOT = path.join(__dirname, "..");
const ART_DIR = path.join(__dirname, "seed-assets", "royal");
const SEED_DIR = path.join(ROOT, "storage", "seed", "royal");
const META_ID = "royal-demo-seed";
const BASE_SEED_ID = "demo-seed";
const TZ = "Asia/Kolkata";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

//---------------------------------------------------------------- helpers
const oid = () => new mongoose.Types.ObjectId();
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chance = (p) => Math.random() < p;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const sample = (arr, n) => shuffle(arr).slice(0, Math.min(n, arr.length));
const dateStr = (d) => new Date(d).toLocaleString("en-US", { timeZone: TZ });
const daysAgo = (min, max) => new Date(NOW - (min + Math.random() * (max - min)) * DAY);
const minutesAgo = (min, max) => new Date(NOW - (min + Math.random() * (max - min)) * 60000);
const flag = (code) => `https://flagcdn.com/w320/${code}.png`;
const firebaseLikeUid = () => crypto.randomBytes(21).toString("base64").replace(/[+/=]/g, "x").slice(0, 28);
const str = (id) => String(id);

const meta = { ids: {}, touchedUsers: [], medalImages: [], tierImages: [] };
const track = (Model, docs) => {
  const key = Model.collection.name;
  meta.ids[key] = (meta.ids[key] || []).concat(docs.map((d) => d._id));
};

async function insert(Model, docs) {
  if (!docs.length) return docs;
  for (const d of docs) {
    if (!d._id) d._id = oid();
    if (!d.createdAt) d.createdAt = new Date();
    if (!d.updatedAt) d.updatedAt = d.createdAt;
  }
  for (let i = 0; i < docs.length; i += 500) await Model.insertMany(docs.slice(i, i + 500), { timestamps: false });
  track(Model, docs);
  console.log(`  + ${String(docs.length).padStart(5)}  ${Model.collection.name}`);
  return docs;
}

async function download(url, fileName, quiet = false) {
  const target = path.join(SEED_DIR, fileName);
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return `storage/seed/royal/${fileName}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
    return `storage/seed/royal/${fileName}`;
  } catch (error) {
    if (!quiet) console.warn(`  ! could not download ${url}: ${error.message}`);
    return "";
  }
}

const emoji = async (code, name) =>
  (await download(`https://fonts.gstatic.com/s/e/notoemoji/latest/${code}/512.png`, `${name}.png`, true)) ||
  (await download(`https://fonts.gstatic.com/s/e/notoemoji/latest/${code}_fe0f/512.png`, `${name}.png`, true)) ||
  (await download(`https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${code}.png`, `${name}.png`));

//bundled artwork (frames, bubbles, entry banners) generated for the Mall
const art = (name) => {
  const source = path.join(ART_DIR, `${name}.png`);
  if (!fs.existsSync(source)) return "";
  fs.copyFileSync(source, path.join(SEED_DIR, `${name}.png`));
  return `storage/seed/royal/${name}.png`;
};

//---------------------------------------------------------------- content
const STORE = [
  ["frame", "Royal Gold Frame", "frame_royal_gold", 12000, 7, true],
  ["frame", "Ruby Rose Frame", "frame_ruby_rose", 8000, 7, false],
  ["frame", "Emerald Crown Frame", "frame_emerald_crown", 15000, 7, false],
  ["frame", "Sapphire Ice Frame", "frame_sapphire_ice", 9000, 7, false],
  ["frame", "Amethyst Night Frame", "frame_amethyst_night", 20000, 7, true],
  ["frame", "Diamond Halo Frame", "frame_diamond_halo", 50000, 7, false, true],
  ["vehicle", "Red Sports Car", ["1f3ce", "veh_sportscar"], 30000, 7, true],
  ["vehicle", "Golden Horse", ["1f40e", "veh_horse"], 25000, 7, false],
  ["vehicle", "Dragon Ride", ["1f409", "veh_dragon"], 99000, 7, true, true],
  ["vehicle", "Private Jet", ["2708", "veh_jet"], 60000, 7, false],
  ["vehicle", "Rocket Launch", ["1f680", "veh_rocket"], 45000, 7, false],
  ["entry", "Golden Wings", "entry_golden_wings", 20000, 7, true],
  ["entry", "Phoenix Flame", "entry_phoenix_flame", 35000, 7, false],
  ["entry", "Neon Comet", "entry_neon_comet", 15000, 7, false],
  ["entry", "Royal Carpet", "entry_royal_carpet", 40000, 7, false, true],
  ["bubble", "Golden Scroll Bubble", "bubble_golden_scroll", 6000, 7, true],
  ["bubble", "Pink Dream Bubble", "bubble_pink_dream", 4000, 7, false],
  ["bubble", "Ocean Glow Bubble", "bubble_ocean_glow", 4000, 7, false],
  ["bubble", "Violet Star Bubble", "bubble_violet_star", 5000, 7, false],
  ["headwear", "King's Crown", ["1f451", "head_crown"], 18000, 7, true],
  ["headwear", "Gentleman Top Hat", ["1f3a9", "head_tophat"], 7000, 7, false],
  ["headwear", "Royal Sun Hat", ["1f452", "head_sunhat"], 3000, 7, false],
  ["headwear", "Flower Crown", ["1f33a", "head_flower"], 5000, 7, false],
  ["headwear", "Graduate Cap", ["1f393", "head_grad"], 4000, 7, false],
];

const MEDAL_ART = [
  ["checkin_days", "1f4c5"], ["gift_coins_received", "1f381"], ["gift_coins_sent", "1f4b0"], ["recharge_coins", "1f48e"],
  ["voice_room_gifts", "1f3a4"], ["moments_posted", "1f4f8"], ["followers", "1f31f"], ["manual", "1f3c5"],
];

const ROOMS = [
  ["Royal Darbar 👑", "chat", "Respect everyone. Mic request karo, sab ko chance milega.", "Welcome to Royal Darbar! Enjoy and be kind 💛", 12],
  ["Midnight Melodies 🎶", "music", "Only songs tonight. Request in chat!", "Gaana sunao, dil jeeto 🎤", 12],
  ["Dil Se Dil Tak ❤️", "love", "Shayari, love talks and late night vibes.", "Welcome! Pyaar baanto 🌹", 8],
  ["Desi Masti Adda 😂", "party", "Fun, jokes and masti. No abuse.", "Hasna mana hai… nahi hai 😄", 16],
  ["Bollywood Antakshari 🎤", "music", "Antakshari every night at 10 PM.", "Next letter in chat ✨", 12],
  ["Chai Pe Charcha ☕", "chat", "Sab topics allowed, bas respect rakho.", "Garma garam chai aur baatein ☕", 8],
  ["PK Battle Arena ⚔️", "game", "Gift battles every hour. Support your team!", "Team choose karo, battle shuru 🔥", 16],
  ["Night Owls Club 🦉", "chat", "For people who never sleep.", "Welcome night owl 🌙", 8],
  ["Shayari Mehfil 🌙", "love", "Apni shayari mic pe sunao.", "Waah waah! Welcome 🌹", 8],
  ["Global Friends 🌍", "chat", "English and Hindi both welcome.", "Hello from everywhere 👋", 12],
];

const MOMENT_TEXTS = [
  "Sunday vibes ☀️", "New frame unlocked 👑 kaisa laga?", "Late night room was so much fun last night 🎶", "Coffee and good music, perfect evening ☕",
  "Thank you everyone for the gifts yesterday 🥰", "Weekend trip to the hills 🏔️", "Missing my family room friends ❤️", "Throwback to the best PK battle ever ⚔️",
  "Kal raat ka antakshari epic tha 😂", "Feeling royal today 💎", "Who is joining my room tonight? 🎤", "Sunsets never get old 🌅",
  "Got my SVIP finally 🎉", "Mood: chai + barish 🌧️", "Room ranking #1 today, thank you all 🙏", "New here, be my friend? 😊",
  "Happy birthday to my CP 🎂💕", "Family meet up was amazing 🥳", "Gym done, now chill 💪", "Good morning Dream Live family 🌸",
];

const COMMENTS = ["Beautiful 😍", "Waah 🔥", "Congrats 🎉", "Nice pic!", "So cute 🥰", "Room me milte hain", "👑👑", "Kya baat hai", "Love this ❤️", "Superb 👌", "Miss you yaar", "Mujhe bhi invite karo 😄"];

const FAMILIES = [
  ["Royal Lions", "1f981", "Strongest family on Dream Live 🦁 Active members only."],
  ["Dil Wale", "2764", "Pyaar, dosti aur masti. Sab welcome hain ❤️"],
  ["Night Kings", "1f451", "Night room rulers 👑 Join for PK battles."],
  ["Golden Roses", "1f339", "Elegant and kind people only 🌹"],
  ["Dragon Squad", "1f409", "We support each other in every room 🐉"],
];

const HONOR_TITLES = ["King of Hearts", "Night Queen", "Room Legend", "Gift Master", "PK Champion", "Golden Voice", "Top Supporter", "Charm Queen"];

const ANNOUNCEMENTS = [
  ["notice", "Welcome to Dream Live 👑", "Create your voice room, invite friends and enjoy royal privileges. Be respectful to everyone.", 1],
  ["notice", "Weekend PK Festival 🔥", "Every Saturday and Sunday 9 PM to 12 AM: double charm points on all voice room gifts.", 2],
  ["notice", "New Mall items arrived ✨", "Dragon Ride vehicle and Diamond Halo frame are now available in the Mall.", 3],
  ["service", "Recharge help", "Facing a recharge problem? Contact support with your user ID and payment screenshot.", 1],
  ["service", "Community rules", "Abuse, nudity and selling coins outside the app lead to a permanent ban.", 2],
  ["agency", "Become an agency owner", "Bring hosts, earn commission every week. Apply from the BD centre.", 1],
];

const FALLBACK_PEOPLE = [
  ["Rahul Mehta", "male"], ["Arjun Singh", "male"], ["Rohit Verma", "male"], ["Karan Malhotra", "male"], ["Vikram Rao", "male"], ["Aman Gupta", "male"],
  ["Siddharth Jain", "male"], ["Nikhil Sharma", "male"], ["Aditya Kulkarni", "male"], ["Varun Chopra", "male"], ["Manish Yadav", "male"], ["Deepak Kumar", "male"],
  ["Saurabh Mishra", "male"], ["Harsh Patel", "male"], ["Yash Agarwal", "male"], ["Abhishek Tiwari", "male"], ["Rajat Saxena", "male"], ["Kunal Shah", "male"],
  ["Mohit Bansal", "male"], ["Tarun Bhatia", "male"], ["Imran Sheikh", "male"], ["Faizan Ansari", "male"], ["Sandeep Nair", "male"], ["Pranav Menon", "male"],
  ["Gaurav Pandey", "male"], ["Anil Deshmukh", "male"], ["Sameer Qureshi", "male"], ["Vivek Raghavan", "male"], ["Ravi Prasad", "male"], ["Kabir Khanna", "male"],
  ["Neha Bhatt", "female"], ["Shreya Pillai", "female"], ["Anjali Das", "female"], ["Priya Sharma", "female"], ["Ananya Verma", "female"], ["Sneha Reddy", "female"],
  ["Kavya Nair", "female"], ["Riya Kapoor", "female"], ["Aditi Joshi", "female"], ["Meera Iyer", "female"], ["Pooja Singh", "female"], ["Isha Malhotra", "female"],
  ["Tanvi Desai", "female"], ["Nisha Gupta", "female"], ["Simran Kaur", "female"], ["Divya Menon", "female"], ["Sana Qureshi", "female"], ["Ishita Roy", "female"],
  ["Palak Jain", "female"], ["Zoya Ansari", "female"], ["Nandini Rao", "female"], ["Rhea Fernandes", "female"], ["Tanya Arora", "female"], ["Kritika Saxena", "female"],
  ["Mahira Sheikh", "female"], ["Aarohi Mehta", "female"], ["Shruti Bansal", "female"], ["Roshni Kulkarni", "female"], ["Mitali Ghosh", "female"], ["Sakshi Tiwari", "female"],
];

const HOST_CHATS = [
  ["Hii 😊 welcome to Dream Live!", "Mera room join karo aaj raat, music night hai 🎶"],
  ["Hello! Aapka profile accha laga 💕", "Free ho to call karo 📞"],
  ["Hey there 👋 new ho kya?", "Main help kar deti hoon, kuch bhi poocho 😊", "Aur haan, Mall mein naye frames aaye hain 👑"],
  ["Good evening ✨", "Aaj PK battle hai, support karoge? ⚔️"],
];

//---------------------------------------------------------------- reset
async function reset() {
  const db = mongoose.connection.db;
  const record = await db.collection("seed_meta").findOne({ _id: META_ID });
  if (!record) {
    console.log("Nothing to reset: no royal demo seed recorded.");
    return;
  }
  //seat presence the running backend created for the demo cast
  if (record.ids?.voicerooms?.length) await db.collection("voiceroommembers").deleteMany({ roomId: { $in: record.ids.voicerooms } });
  for (const [collection, ids] of Object.entries(record.ids || {})) {
    const { deletedCount } = await db.collection(collection).deleteMany({ _id: { $in: ids } });
    console.log(`  - ${String(deletedCount).padStart(5)}  ${collection}`);
  }
  //users that existed before (demo seed users and real accounts touched here) lose the royal state this script gave them
  if (record.touchedUsers?.length) {
    await User.updateMany(
      { _id: { $in: record.touchedUsers } },
      { $set: { wealth: 0, charm: 0, diamonds: 0, honorTitle: "", familyId: null, cpPartnerId: null } },
    );
    for (const id of record.touchedUsers) {
      await syncMembership(id);
      await syncUserRoles(id);
      await syncEquipped(id);
    }
    console.log(`  ~ ${String(record.touchedUsers.length).padStart(5)}  users restored`);
  }
  //real accounts: give back exactly what --real added
  for (const c of record.realCharm || []) await User.updateOne({ _id: c.userId }, { $inc: { charm: -c.amount } });
  for (const w of record.realWealth || []) await User.updateOne({ _id: w.userId }, { $inc: { wealth: -w.amount } });
  if (record.realDiamonds?.length) await User.updateMany({ _id: { $in: record.realDiamonds } }, { $set: { diamonds: 0 } });
  for (const m of record.realMomentCounts || []) await Moment.updateOne({ _id: m.momentId }, { $inc: { likeCount: -m.likes, commentCount: -m.comments } });
  if (record.agencyBd?.length) await db.collection("agencies").updateMany({ _id: { $in: record.agencyBd } }, { $set: { bdUserId: null } });
  if (record.medalImages?.length) await Medal.updateMany({ _id: { $in: record.medalImages } }, { $set: { image: "" } });
  if (record.tierImages?.length) await MembershipTier.updateMany({ _id: { $in: record.tierImages } }, { $set: { badgeImage: "" } });
  await db.collection("seed_meta").deleteOne({ _id: META_ID });
  fs.rmSync(SEED_DIR, { recursive: true, force: true });
  console.log("Royal demo data removed. Restart the backend.");
}

//---------------------------------------------------------------- seed
async function seed() {
  const db = mongoose.connection.db;
  if (await db.collection("seed_meta").findOne({ _id: META_ID })) {
    console.log("Royal demo data is already seeded. Run with --reset first to seed again.");
    return;
  }
  fs.mkdirSync(SEED_DIR, { recursive: true });
  await require("../util/royalDefaults")();

  const usedUniqueIds = new Set([...(await User.distinct("uniqueId")), ...(await Host.distinct("uniqueId"))]);
  const uniqueId = () => {
    let id;
    do id = String(rand(10000000, 99999999));
    while (usedUniqueIds.has(id));
    usedUniqueIds.add(id);
    return id;
  };
  const usedHistoryIds = new Set(await History.distinct("uniqueId"));
  const historyId = () => {
    let id;
    do id = `HIS-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    while (usedHistoryIds.has(id));
    usedHistoryIds.add(id);
    return id;
  };

  //------------------------------------------------ catalogue
  console.log("Catalogue:");
  let storeItems = await StoreItem.find({ isActive: true }).lean();
  if (storeItems.length === 0) {
    const docs = [];
    for (let i = 0; i < STORE.length; i++) {
      const [category, name, source, price, durationDays, isFeatured, vipOnly] = STORE[i];
      const image = Array.isArray(source) ? await emoji(source[0], source[1]) : art(source);
      if (!image) continue;
      docs.push({ category, name, image, animation: "", price, durationDays, vipOnly: Boolean(vipOnly), isActive: true, isFeatured: Boolean(isFeatured), sort: i, createdAt: daysAgo(20, 30) });
    }
    storeItems = await insert(StoreItem, docs);
  } else {
    console.log(`  = keep   storeitems (already has ${storeItems.length})`);
  }
  const itemsBy = (category) => storeItems.filter((i) => i.category === category);

  const medals = await Medal.find({ isActive: true }).lean();
  for (const m of medals.filter((m) => !m.image)) {
    const code = (MEDAL_ART.find(([metric]) => metric === m.metric) || MEDAL_ART[MEDAL_ART.length - 1])[1];
    const image = await emoji(code, `medal_${m.metric}`);
    if (!image) continue;
    await Medal.updateOne({ _id: m._id }, { $set: { image } });
    meta.medalImages.push(m._id);
  }
  const tiers = await MembershipTier.find({ isActive: true }).sort({ type: 1, level: 1 }).lean();
  for (const t of tiers.filter((t) => !t.badgeImage)) {
    const image = await emoji(t.type === "svip" ? "1f48e" : "1f451", `badge_${t.type}`);
    if (!image) continue;
    await MembershipTier.updateOne({ _id: t._id }, { $set: { badgeImage: image } });
    meta.tierImages.push(t._id);
  }
  console.log(`  ~ images on ${meta.medalImages.length} medals and ${meta.tierImages.length} plans`);

  //------------------------------------------------ people
  console.log("People:");
  const baseSeed = await db.collection("seed_meta").findOne({ _id: BASE_SEED_ID });
  let pool = [];
  let hosts = [];
  if (baseSeed) {
    pool = await User.find({ _id: { $in: baseSeed.ids?.users || [] }, isBlock: false }).lean();
    hosts = await Host.find({ _id: { $in: baseSeed.ids?.hosts || [] }, status: 2, isBlock: false }).lean();
    meta.touchedUsers.push(...pool.map((u) => u._id));
    console.log(`  using ${pool.length} users and ${hosts.length} hosts from the demo seed`);
  } else {
    const users = [];
    const portraits = { male: shuffle(Array.from({ length: 90 }, (_, i) => i + 1)), female: shuffle(Array.from({ length: 90 }, (_, i) => i + 1)) };
    for (const [name, gender] of FALLBACK_PEOPLE) {
      const n = portraits[gender].pop();
      const image = await download(`https://randomuser.me/api/portraits/${gender === "male" ? "men" : "women"}/${n}.jpg`, `user_${gender}_${n}.jpg`);
      const uid = firebaseLikeUid();
      const createdAt = daysAgo(5, 60);
      users.push({
        name, gender, image, age: rand(20, 36), bio: "", country: "india", countryFlagImage: flag("in"),
        loginType: 2, identity: uid, firebaseUid: uid, provider: "google.com", uniqueId: uniqueId(),
        coin: rand(500, 20000), rechargedCoins: rand(0, 50000), isOnline: chance(0.5), lastlogin: dateStr(daysAgo(0, 2)), date: dateStr(createdAt), createdAt,
      });
    }
    pool = await insert(User, users);
    //a few of the women are hosts so real accounts get chats from them
    const hostDocs = pool.filter((u) => u.gender === "female").slice(0, 8).map((u) => ({
      _id: oid(), userId: u._id, name: u.name, gender: "female", age: u.age, image: u.image, photoGallery: [u.image], country: u.country,
      countryFlagImage: u.countryFlagImage, uniqueId: uniqueId(), status: 2, isOnline: chance(0.6), language: ["Hindi", "English"],
      privateCallRate: 45, audioCallRate: 35, chatRate: 15, date: dateStr(u.createdAt), createdAt: u.createdAt,
    }));
    hosts = await insert(Host, hostDocs);
    for (const h of hosts) await User.updateOne({ _id: h.userId }, { $set: { isHost: true, hostId: h._id } });
  }
  if (pool.length < 12) throw new Error(`Only ${pool.length} usable users; need at least 12.`);
  const seededIds = new Set(pool.map((u) => str(u._id)));
  const byId = new Map(pool.map((u) => [str(u._id), u]));
  const nameOf = (id) => byId.get(str(id))?.name || "Someone";

  //------------------------------------------------ royal status
  console.log("Royal status:");
  const ranked = shuffle(pool);
  const userUpdates = new Map(); //id -> $set
  const setFor = (id, fields) => userUpdates.set(str(id), { ...(userUpdates.get(str(id)) || {}), ...fields });

  //wealth / charm ladders for the rankings
  ranked.forEach((u, i) => {
    const wealth = i < 30 ? Math.round(5000000 / (i + 1) + rand(0, 20000)) : rand(0, 3000);
    setFor(u._id, { wealth, diamonds: rand(0, 25000) });
  });
  shuffle(pool).forEach((u, i) => setFor(u._id, { charm: i < 30 ? Math.round(3000000 / (i + 1) + rand(0, 15000)) : rand(0, 2000) }));
  ranked.slice(0, HONOR_TITLES.length).forEach((u, i) => setFor(u._id, { honorTitle: HONOR_TITLES[i] }));

  //memberships: the richest wear nobility, a wider group SVIP
  const nobility = tiers.filter((t) => t.type === "nobility").sort((a, b) => b.level - a.level);
  const svip = tiers.filter((t) => t.type === "svip").sort((a, b) => b.level - a.level);
  const memberships = [];
  const nobleOrder = [0, 1, 2, 2, 3, 3, 4, 4, 4];
  nobleOrder.forEach((tierIdx, i) => {
    const tier = nobility[Math.min(tierIdx, nobility.length - 1)];
    const u = ranked[i];
    if (!tier || !u) return;
    memberships.push({ userId: u._id, type: "nobility", tierId: tier._id, level: tier.level, name: tier.name, startedAt: daysAgo(1, 20), expiresAt: new Date(NOW + rand(8, 28) * DAY) });
  });
  ranked.slice(2, 16).forEach((u, i) => {
    const tier = svip[Math.min(Math.floor(i / 5), svip.length - 1)];
    if (!tier) return;
    memberships.push({ userId: u._id, type: "svip", tierId: tier._id, level: tier.level, name: tier.name, startedAt: daysAgo(1, 20), expiresAt: new Date(NOW + rand(8, 28) * DAY) });
  });
  await insert(UserMembership, memberships);

  //display roles (badges and frames)
  const admin = await Admin.findOne().select("_id").lean();
  const ROLE_PLAN = ["global_official", "official", "super_admin", "admin", "admin", "bd_leader", "bd", "bd", "super_coin_seller", "coin_seller", "coin_seller", "agency_owner", "agency_owner"];
  const roleHolders = shuffle(pool).slice(0, ROLE_PLAN.length);
  const roles = roleHolders.map((u, i) => ({
    userId: u._id, role: ROLE_PLAN[i], expiresAt: chance(0.5) ? null : new Date(NOW + rand(10, 60) * DAY), note: "Demo data",
    grantedByType: "admin", grantedById: admin?._id || oid(), createdAt: daysAgo(3, 40),
  }));
  await insert(UserRole, roles);

  //Mall items worn by people (frames only matter without a role frame, so give them to others)
  const roleIds = new Set(roleHolders.map((u) => str(u._id)));
  const inventory = [];
  const dress = (u, categories) => {
    for (const category of categories) {
      const list = itemsBy(category);
      if (!list.length) continue;
      const item = pick(list);
      inventory.push({ userId: u._id, itemId: item._id, category, expiresAt: new Date(NOW + rand(3, 7) * DAY), isEquipped: true, giftedBy: chance(0.3) ? pick(pool)._id : null, createdAt: daysAgo(0, 4) });
    }
  };
  ranked.slice(0, 12).forEach((u) => dress(u, roleIds.has(str(u._id)) ? ["vehicle", "entry", "bubble", "headwear"] : ["frame", "vehicle", "entry", "bubble", "headwear"]));
  ranked.slice(12, 30).forEach((u) => dress(u, sample(roleIds.has(str(u._id)) ? ["bubble", "headwear"] : ["frame", "bubble", "headwear", "vehicle"], rand(1, 2))));
  await insert(Inventory, inventory);

  //medals: let the automatic ones be earned from the data, plus a few manual awards
  const manualMedals = medals.filter((m) => m.metric === "manual");
  const userMedals = [];
  for (const u of ranked.slice(0, 20)) {
    for (const m of sample(medals.filter((m) => m.metric !== "manual"), rand(1, 3))) userMedals.push({ userId: u._id, medalId: m._id, source: "auto", expiresAt: null, isWorn: true, createdAt: daysAgo(0, 20) });
    if (manualMedals.length && chance(0.3)) userMedals.push({ userId: u._id, medalId: pick(manualMedals)._id, source: "admin", expiresAt: null, isWorn: true, createdAt: daysAgo(0, 20) });
  }
  await insert(UserMedal, userMedals);

  //------------------------------------------------ voice rooms
  console.log("Voice rooms:");
  const usedRoomIds = new Set(await VoiceRoom.distinct("roomId"));
  const ownersWithRoom = new Set((await VoiceRoom.distinct("ownerId")).map(str));
  const roomCount = Math.min(ROOMS.length, Math.floor(pool.length / 6));
  //the best dressed (top of the wealth ladder) own the rooms; everyone else sits on one room's mic
  const owners = ranked.filter((u) => !ownersWithRoom.has(str(u._id))).slice(0, roomCount);
  const ownerIds = new Set(owners.map((u) => str(u._id)));
  const speakers = shuffle(pool.filter((u) => !ownerIds.has(str(u._id))));
  const perRoom = Math.floor(speakers.length / Math.max(owners.length, 1));
  const rooms = [];
  for (let r = 0; r < owners.length; r++) {
    const [name, category, announcement, welcomeMessage, seatCount] = ROOMS[r];
    const group = speakers.slice(r * perRoom, (r + 1) * perRoom);
    const seatedOthers = group.slice(0, seatCount - rand(2, 4) - 1);
    const inRoom = new Set([str(owners[r]._id), ...group.map((u) => str(u._id))]);
    //listeners: the rest of the group plus people who are on the mic in other rooms
    const audience = [...group.slice(seatedOthers.length), ...sample(pool.filter((u) => !inRoom.has(str(u._id))), rand(4, 14))];
    const cast = [owners[r], ...seatedOthers, ...audience];
    let roomId;
    do roomId = String(rand(1000000, 9999999));
    while (usedRoomIds.has(roomId));
    usedRoomIds.add(roomId);

    const seated = 1 + seatedOthers.length;
    const lockedSeat = seatCount - 1;
    const demoCast = cast.map((u, i) => ({ userId: u._id, seatIndex: i < seated ? i : -1 }));
    const seats = Array.from({ length: seatCount }, (_, index) => ({ index, userId: null, agoraUid: 0, isLocked: index === lockedSeat && chance(0.5), isMuted: false, isSelfMuted: false }));
    rooms.push({
      roomId, ownerId: cast[0]._id, admins: cast.slice(1, 3).map((u) => u._id), bannedUserIds: [], name, announcement, welcomeMessage,
      coverImage: "", theme: "royal", category, country: cast[0].country || "india", language: pick(["hindi", "english", "hindi"]),
      passwordHash: "", isPasswordProtected: false, seatCount, seats, channel: `voice_${roomId}`, isActive: true, isSuspended: false,
      participantCount: 0, giftCoins: rand(20000, 3000000), lastActiveAt: new Date(), isDemo: true, demoCast, createdAt: daysAgo(1, 30),
    });
  }
  await insert(VoiceRoom, rooms);

  //voice room gifts over the last week feed the weekly ranking and the room-star medal
  const gifts = await mongoose.connection.db.collection("gifts").find({ isDelete: { $ne: true } }).project({ _id: 1, coin: 1, image: 1, type: 1 }).toArray();
  const histories = [];
  if (gifts.length && rooms.length) {
    for (let i = 0; i < 120; i++) {
      const room = pick(rooms);
      const sender = pick(room.demoCast).userId;
      const receiver = pick(room.demoCast.filter((c) => str(c.userId) !== str(sender))).userId;
      const gift = pick(gifts);
      const giftCount = gift.coin <= 50 ? pick([1, 5, 10, 99]) : pick([1, 1, 2]);
      const at = daysAgo(0, 6.5);
      histories.push({
        uniqueId: historyId(), type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender, receiverUserId: receiver, voiceRoomId: room._id,
        giftId: gift._id, giftCoin: gift.coin, giftImage: gift.image || "", giftType: gift.type || 1, giftCount,
        userCoin: gift.coin * giftCount, adminCoin: gift.coin * giftCount, date: dateStr(at), createdAt: at,
      });
    }
  }
  await insert(History, histories);

  //------------------------------------------------ moments
  console.log("Moments:");
  const photos = [];
  for (let i = 1; i <= 24; i++) {
    const p = await download(`https://picsum.photos/seed/dreamlive${i}/800/800`, `moment_${String(i).padStart(2, "0")}.jpg`, true);
    if (p) photos.push(p);
  }
  const moments = [];
  const likes = [];
  const comments = [];
  for (let i = 0; i < 48; i++) {
    const author = pick(pool);
    const createdAt = i < 6 ? minutesAgo(5, 180) : daysAgo(0, 12);
    const images = photos.length && chance(0.75) ? sample(photos, pick([1, 1, 1, 2, 3])) : [];
    const moment = { _id: oid(), userId: author._id, text: pick(MOMENT_TEXTS), images, likeCount: 0, commentCount: 0, reportCount: 0, isHidden: false, createdAt };
    for (const liker of sample(pool.filter((u) => u !== author), rand(2, 25))) likes.push({ momentId: moment._id, userId: liker._id, createdAt: new Date(createdAt.getTime() + rand(1, 600) * 60000) });
    moment.likeCount = likes.filter((l) => l.momentId === moment._id).length;
    for (let c = rand(0, 6); c > 0; c--) {
      const commenter = pick(pool);
      comments.push({ momentId: moment._id, userId: commenter._id, text: pick(COMMENTS), replyToUserId: chance(0.2) ? author._id : null, createdAt: new Date(createdAt.getTime() + rand(1, 900) * 60000) });
      moment.commentCount++;
    }
    moments.push(moment);
  }
  for (const l of likes) if (l.createdAt > new Date()) l.createdAt = new Date();
  for (const c of comments) if (c.createdAt > new Date()) c.createdAt = new Date();
  await insert(Moment, moments);
  await insert(MomentLike, likes);
  await insert(MomentComment, comments);

  //------------------------------------------------ families
  console.log("Families:");
  const alreadyInFamily = new Set((await FamilyMember.distinct("userId")).map(str));
  const familyPeople = shuffle(pool.filter((u) => !alreadyInFamily.has(str(u._id))));
  const usedFamilyIds = new Set(await Family.distinct("familyId"));
  const families = [];
  const familyMembers = [];
  const familyApps = [];
  let cursor = 0;
  for (const [name, code, announcement] of FAMILIES) {
    const size = rand(5, 10);
    const members = familyPeople.slice(cursor, cursor + size);
    cursor += size;
    if (members.length < 3) break;
    let familyId;
    do familyId = String(rand(100000, 999999));
    while (usedFamilyIds.has(familyId));
    usedFamilyIds.add(familyId);
    const family = {
      _id: oid(), familyId, name, image: await emoji(code, `family_${code}`), announcement, ownerId: members[0]._id,
      memberCount: members.length, maxMembers: pick([20, 30, 50]), contribution: rand(50000, 4000000), isDisbanded: false, createdAt: daysAgo(10, 60),
    };
    families.push(family);
    members.forEach((u, i) => {
      familyMembers.push({ familyId: family._id, userId: u._id, role: i === 0 ? "owner" : i < 3 ? "admin" : "member", createdAt: daysAgo(1, 10) });
      setFor(u._id, { familyId: family._id });
    });
  }
  for (const family of families) {
    for (const u of sample(familyPeople.slice(cursor), 2)) familyApps.push({ familyId: family._id, userId: u._id, status: "pending", createdAt: daysAgo(0, 3) });
  }
  await insert(Family, families);
  await insert(FamilyMember, familyMembers);
  await insert(FamilyApplication, familyApps);

  //------------------------------------------------ CP couples
  console.log("CP:");
  const busyCp = new Set((await CpRelation.find({ status: { $in: ["active", "pending"] } }).select("inviterId inviteeId").lean()).flatMap((r) => [str(r.inviterId), str(r.inviteeId)]));
  const men = shuffle(pool.filter((u) => u.gender === "male" && !busyCp.has(str(u._id))));
  const women = shuffle(pool.filter((u) => u.gender !== "male" && !busyCp.has(str(u._id))));
  const couples = [];
  for (let i = 0; i < Math.min(7, men.length, women.length); i++) {
    const [a, b] = chance(0.5) ? [men[i], women[i]] : [women[i], men[i]];
    const startedAt = daysAgo(2, 60);
    couples.push({ inviterId: a._id, inviteeId: b._id, status: "active", points: rand(5000, 900000), startedAt, createdAt: startedAt });
    setFor(a._id, { cpPartnerId: b._id });
    setFor(b._id, { cpPartnerId: a._id });
  }
  await insert(CpRelation, couples);
  const inCouple = new Set(couples.flatMap((c) => [str(c.inviterId), str(c.inviteeId)]));

  //------------------------------------------------ social graph
  console.log("Social:");
  const existingFollows = new Set((await UserFollow.find({ followerId: { $in: pool.map((u) => u._id) } }).select("followerId followingId").lean()).map((f) => `${f.followerId}:${f.followingId}`));
  const follows = [];
  const follow = (a, b, createdAt) => {
    const key = `${a}:${b}`;
    if (str(a) === str(b) || existingFollows.has(key)) return;
    existingFollows.add(key);
    follows.push({ followerId: a, followingId: b, createdAt });
  };
  for (const u of pool) for (const t of sample(pool, rand(4, 14))) follow(u._id, t._id, daysAgo(0, 30));
  //the top of the ranking has a big fan base
  for (const star of ranked.slice(0, 5)) for (const fan of sample(pool, Math.floor(pool.length * 0.6))) follow(fan._id, star._id, daysAgo(0, 30));

  const existingVisits = new Set((await ProfileVisit.find({ profileUserId: { $in: pool.map((u) => u._id) } }).select("profileUserId visitorId").lean()).map((v) => `${v.profileUserId}:${v.visitorId}`));
  const visits = [];
  const visit = (profileUserId, visitorId, visitedAt) => {
    const key = `${profileUserId}:${visitorId}`;
    if (str(profileUserId) === str(visitorId) || existingVisits.has(key)) return;
    existingVisits.add(key);
    visits.push({ _id: oid(), profileUserId, visitorId, visitedAt });
  };
  for (const u of pool) for (const v of sample(pool, rand(2, 8))) visit(u._id, v._id, daysAgo(0, 7));

  //------------------------------------------------ announcements and BD
  console.log("Announcements and BD:");
  if ((await Announcement.countDocuments()) === 0) {
    const banners = [art("banner_welcome"), art("banner_pk"), art("banner_mall")];
    await insert(Announcement, ANNOUNCEMENTS.map(([category, title, body, sort], i) => ({ category, title, body, image: banners[i] || "", link: "", isActive: true, sort, createdAt: daysAgo(0, 10) })));
  } else {
    console.log("  = keep   announcements (already has data)");
  }
  const bdApplicants = sample(pool.filter((u) => !roleIds.has(str(u._id))), 4);
  await insert(BdApplication, bdApplicants.map((u, i) => ({
    userId: u._id, contact: `+91 9${rand(100000000, 999999999)}`,
    message: pick(["I have 15 hosts ready to join.", "Running a WhatsApp group of 300 creators, want to become BD.", "Experienced agency manager from Jaipur.", "Can onboard 10 agencies in a month."]),
    status: i < 3 ? "pending" : "rejected", decidedAt: i < 3 ? null : daysAgo(0, 3), createdAt: daysAgo(0, 5),
  })));

  //------------------------------------------------ real accounts
  console.log("Real accounts:");
  const baseHostUserIds = hosts.map((h) => h.userId).filter(Boolean).map(str);
  const realUsers = await User.find({ _id: { $nin: [...seededIds, ...baseHostUserIds].map((id) => new mongoose.Types.ObjectId(id)) }, isBlock: false })
    .select("_id name")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  const notifications = [];
  const cpInvites = [];
  const realInventory = [];
  const chatTopics = [];
  const chats = [];
  const cpSingles = shuffle(pool.filter((u) => !inCouple.has(str(u._id))));
  const giftItems = ["frame", "vehicle", "bubble", "entry", "headwear"].map((c) => itemsBy(c)[0]).filter(Boolean);
  for (const real of realUsers) {
    const fans = sample(pool, rand(8, 16));
    for (const fan of fans) follow(fan._id, real._id, daysAgo(0, 5));
    for (const v of sample(pool, rand(5, 10))) visit(real._id, v._id, daysAgo(0, 3));
    notifications.push({ user: real._id, notificationPersonType: 1, title: "👥 New followers", message: `${fans[0].name} and ${fans.length - 1} others started following you.`, image: "", date: dateStr(new Date()), createdAt: minutesAgo(10, 120) });

    if (!busyCp.has(str(real._id)) && cpSingles.length) {
      const inviter = cpSingles.pop();
      cpInvites.push({ inviterId: inviter._id, inviteeId: real._id, status: "pending", points: 0, createdAt: minutesAgo(30, 600) });
      notifications.push({ user: real._id, notificationPersonType: 1, title: "💕 CP invitation", message: `${inviter.name} wants to be your CP. Open CP to accept or decline.`, image: "", date: dateStr(new Date()), createdAt: minutesAgo(30, 600) });
    }

    const owned = new Set((await Inventory.find({ userId: real._id }).select("itemId").lean()).map((i) => str(i.itemId)));
    const giver = pick(ranked.slice(0, 10));
    for (const item of giftItems) {
      if (owned.has(str(item._id))) continue;
      realInventory.push({ userId: real._id, itemId: item._id, category: item.category, expiresAt: new Date(NOW + 7 * DAY), isEquipped: false, giftedBy: giver._id, createdAt: minutesAgo(5, 60) });
    }
    if (realInventory.some((i) => str(i.userId) === str(real._id))) {
      notifications.push({ user: real._id, notificationPersonType: 1, title: "🎁 Gift in your Bag", message: `${giver.name} sent you Mall items. Open Me → Bag to wear them.`, image: "", date: dateStr(new Date()), createdAt: minutesAgo(5, 60) });
    }

    if (hosts.length && !(await ChatTopic.exists({ $or: [{ senderId: real._id }, { receiverId: real._id }] }))) {
      for (const host of sample(hosts, 3)) {
        const topic = { _id: oid(), senderId: real._id, receiverId: host._id, chatId: null, messageCount: 0, createdAt: minutesAgo(30, 300) };
        let at = topic.createdAt.getTime();
        const script = pick(HOST_CHATS);
        script.forEach((message, i) => {
          at += rand(1, 8) * 60000;
          chats.push({ _id: oid(), chatTopicId: topic._id, senderId: host._id, messageType: 1, message, image: "", audio: "", isRead: false, date: dateStr(at), createdAt: new Date(Math.min(at, Date.now())) });
          topic.messageCount = i + 1;
        });
        topic.chatId = chats[chats.length - 1]._id;
        topic.updatedAt = chats[chats.length - 1].createdAt;
        chatTopics.push(topic);
      }
    }
  }
  console.log(`  real accounts found: ${realUsers.length}`);

  await insert(UserFollow, follows);
  await insert(ProfileVisit, visits);
  await insert(CpRelation, cpInvites);
  await insert(Inventory, realInventory);
  await insert(ChatTopic, chatTopics);
  await insert(Chat, chats);
  await insert(Notification, notifications);

  //------------------------------------------------ denormalised user fields
  console.log("Syncing users:");
  for (const [id, fields] of userUpdates) await User.updateOne({ _id: id }, { $set: fields });
  for (const u of pool) {
    await syncMembership(u._id);
    await syncUserRoles(u._id);
    await syncEquipped(u._id);
  }
  console.log(`  ~ ${String(pool.length).padStart(5)}  users`);

  await db.collection("seed_meta").insertOne({ _id: META_ID, createdAt: new Date(), ...meta });
  console.log(
    `Done. Rooms: ${rooms.length}, moments: ${moments.length}, families: ${families.length}, CP couples: ${couples.length}, real accounts given test data: ${realUsers.length}. Restart the backend.`,
  );
}

//---------------------------------------------------------------- extras (run once after seeding)
//coin history for every royal action, lucky-wheel spins, BD-to-agency links, staff roles, audit log,
//host complaints and reported moments; recorded in the same seed_meta so --reset removes them too
async function extras() {
  const db = mongoose.connection.db;
  const record = await db.collection("seed_meta").findOne({ _id: META_ID });
  if (!record) {
    console.log("Run the seeder first.");
    return;
  }
  if (record.extras) {
    console.log("Extras are already seeded.");
    return;
  }
  const GameSpin = require("../models/gameSpin.model");
  const Role = require("../models/role.model");
  const AuditLog = require("../models/auditLog.model");
  const Agency = require("../models/agency.model");
  const Report = require("../models/report.model");

  const usedHistoryIds = new Set(await History.distinct("uniqueId"));
  const historyId = () => {
    let id;
    do id = `HIS-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    while (usedHistoryIds.has(id));
    usedHistoryIds.add(id);
    return id;
  };
  const ids = (name) => record.ids?.[name] || [];
  const poolIds = [...(record.touchedUsers || []), ...ids("users")];
  const pool = await User.find({ _id: { $in: poolIds } }).select("_id name gender diamonds").lean();
  if (!pool.length) throw new Error("No seeded users found.");
  const hist = (type, userId, userCoin, at, extra = {}) => ({ uniqueId: historyId(), type, userId, userCoin, date: dateStr(at), createdAt: at, ...extra });
  const histories = [];

  console.log("Coin history:");
  for (const inv of await Inventory.find({ _id: { $in: ids("inventories") } }).populate("itemId", "price").lean()) {
    if (!inv.itemId) continue;
    histories.push(hist(HISTORY_TYPE.STORE_PURCHASE, inv.giftedBy || inv.userId, inv.itemId.price, inv.createdAt, { receiverUserId: inv.giftedBy ? inv.userId : undefined, adminCoin: inv.itemId.price }));
  }
  const memberships = await UserMembership.find({ _id: { $in: ids("usermemberships") } }).populate("tierId", "price dailyCoins").lean();
  for (const m of memberships) {
    if (!m.tierId) continue;
    histories.push(hist(HISTORY_TYPE.MEMBERSHIP_PURCHASE, m.userId, m.tierId.price, m.startedAt, { adminCoin: m.tierId.price }));
    if (m.type === "svip" && m.tierId.dailyCoins) {
      for (let d = 0; d < rand(2, 6); d++) histories.push(hist(HISTORY_TYPE.SVIP_DAILY_COINS, m.userId, m.tierId.dailyCoins, daysAgo(d, d + 0.9)));
    }
  }
  for (const f of await Family.find({ _id: { $in: ids("families") } }).lean()) histories.push(hist(HISTORY_TYPE.FAMILY_CREATE, f.ownerId, 0, f.createdAt));
  for (const c of await CpRelation.find({ _id: { $in: ids("cprelations") } }).lean()) histories.push(hist(HISTORY_TYPE.CP_INVITE, c.inviterId, 0, c.createdAt));
  for (const u of sample(pool, 20)) {
    for (let i = rand(1, 3); i > 0; i--) {
      const diamonds = pick([100, 200, 500, 1000, 2500]);
      histories.push(hist(HISTORY_TYPE.DIAMOND_EXCHANGE, u._id, diamonds, daysAgo(0, 14)));
    }
  }

  //lucky wheel: a few days of spins per person, matching history rows
  const prizes = [10, 20, 50, 100, 200, 0, 500, 1000];
  const spins = [];
  for (const u of sample(pool, Math.min(40, pool.length))) {
    for (let d = 0; d < rand(1, 5); d++) {
      const at = daysAgo(d, d + 0.9);
      const won = pick(prizes);
      spins.push({ userId: u._id, day: at.toISOString().slice(0, 10), spins: 1, coinsWon: won, createdAt: at });
      if (won) histories.push(hist(HISTORY_TYPE.LUCKY_WHEEL, u._id, won, at));
    }
  }
  const uniqueSpins = [...new Map(spins.map((s) => [`${s.userId}:${s.day}`, s])).values()];
  const existingSpins = new Set((await GameSpin.find({ userId: { $in: uniqueSpins.map((s) => s.userId) } }).select("userId day").lean()).map((s) => `${s.userId}:${s.day}`));
  await insert(GameSpin, uniqueSpins.filter((s) => !existingSpins.has(`${s.userId}:${s.day}`)));
  await insert(History, histories);

  console.log("BD, staff and moderation:");
  //BD role holders bring in agencies that have no BD yet
  const bdIds = (await UserRole.find({ _id: { $in: ids("userroles") }, role: { $in: ["bd", "bd_leader"] } }).select("userId").lean()).map((r) => r.userId);
  const agencies = await Agency.find({ bdUserId: null }).select("_id").limit(bdIds.length * 2).lean();
  const agencyBd = [];
  for (let i = 0; i < agencies.length && bdIds.length; i++) {
    await Agency.updateOne({ _id: agencies[i]._id }, { $set: { bdUserId: bdIds[i % bdIds.length] } });
    agencyBd.push(agencies[i]._id);
  }
  console.log(`  ~ ${String(agencyBd.length).padStart(5)}  agencies linked to a BD`);

  const STAFF = [
    ["Moderator", ["User", "Report", "Moment", "Voice Room", "Family"], ["List", "Update"]],
    ["Finance", ["Withdrawal", "Plan", "Plan History", "Mall", "SVIP & Nobility"], ["List", "Create", "Update"]],
    ["Support", ["User", "Host", "Host Request", "Report", "Announcement"], ["List", "Update"]],
    ["BD Manager", ["BD", "Agency", "Host"], ["List", "Create", "Update"]],
  ];
  const takenRoles = new Set(await Role.distinct("name"));
  await insert(Role, STAFF.filter(([name]) => !takenRoles.has(name)).map(([name, modules, actions]) => ({ name, permissions: modules.map((module) => ({ module, actions })), isActive: true, createdAt: daysAgo(10, 30) })));

  const admin = await Admin.findOne().select("_id email").lean();
  const grants = await UserRole.find({ _id: { $in: ids("userroles") } }).lean();
  await insert(AuditLog, grants.map((g) => ({
    actorType: "admin", actorId: admin?._id || null, actorEmail: admin?.email || "", action: "role.grant", targetType: "user", targetId: g.userId,
    details: { role: g.role, expiresAt: g.expiresAt, note: g.note }, ip: "", createdAt: g.createdAt,
  })));

  const hostsList = await Host.find({ status: 2, isBlock: false }).select("_id").limit(30).lean();
  const CATEGORIES = [["Abusive language", "Host was rude in a private call."], ["Fake profile", "Photos look different from the video."], ["Asked for money", "Asked me to pay outside the app."], ["Did not answer", "Accepted the call but stayed silent."]];
  const evidence = (await Moment.find({ _id: { $in: ids("moments") }, "images.0": { $exists: true } }).select("images").limit(4).lean()).map((m) => m.images[0]);
  if (hostsList.length) {
    await insert(Report, CATEGORIES.map(([category, reason], i) => ({
      reporterId: pick(pool)._id, reporterRole: "user", targetId: pick(hostsList)._id, targetRole: "host", reason, category,
      evidenceImage: evidence[i] || "", status: i === 3 ? 2 : 1, proceedAt: i === 3 ? daysAgo(0, 1) : null, createdAt: daysAgo(0, 4),
    })));
  }
  const reported = await Moment.find({ _id: { $in: ids("moments") } }).select("_id").limit(3).lean();
  await Moment.updateMany({ _id: { $in: reported.map((m) => m._id) } }, { $set: { reportCount: 3 } });

  const push = Object.fromEntries(Object.entries(meta.ids).map(([k, v]) => [`ids.${k}`, { $each: v }]));
  await db.collection("seed_meta").updateOne({ _id: META_ID }, { $push: { ...push, agencyBd: { $each: agencyBd } }, $set: { extras: true } });
  console.log("Extras done.");
}

//---------------------------------------------------------------- real accounts (run any time; each account once)
//fills every Me / profile option for real accounts: friends, medals, diamonds, gift wall and supporters,
//a past complaint, and likes / comments on their own moments
async function realAccounts() {
  const db = mongoose.connection.db;
  const record = await db.collection("seed_meta").findOne({ _id: META_ID });
  if (!record) {
    console.log("Run the seeder first.");
    return;
  }
  const Report = require("../models/report.model");
  const ids = (name) => record.ids?.[name] || [];
  const seeded = [...(record.touchedUsers || []), ...ids("users")];
  const done = (record.realDone || []).map(str);
  const pool = await User.find({ _id: { $in: seeded }, isBlock: false }).select("_id name gender").lean();
  const realUsers = await User.find({ _id: { $nin: [...seeded, ...done.map((d) => new mongoose.Types.ObjectId(d))] }, isBlock: false, isHost: { $ne: true } })
    .select("_id name diamonds")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  if (!pool.length || !realUsers.length) {
    console.log(`Nothing to do (seeded people: ${pool.length}, new real accounts: ${realUsers.length}).`);
    return;
  }

  const usedHistoryIds = new Set(await History.distinct("uniqueId"));
  const historyId = () => {
    let id;
    do id = `HIS-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    while (usedHistoryIds.has(id));
    usedHistoryIds.add(id);
    return id;
  };
  const gifts = await db.collection("gifts").find({ isDelete: { $ne: true } }).project({ _id: 1, coin: 1, image: 1, type: 1 }).toArray();
  const rooms = await VoiceRoom.find({ _id: { $in: ids("voicerooms") } }).select("_id").lean();
  const medals = await Medal.find({ isActive: true }).select("_id").lean();
  const hostsList = await Host.find({ status: 2, isBlock: false }).select("_id").limit(30).lean();

  const follows = [];
  const userMedals = [];
  const histories = [];
  const reports = [];
  const likes = [];
  const comments = [];
  const charm = [];
  const diamonds = [];
  const momentCounts = [];
  const wealth = [];
  for (const real of realUsers) {
    //follow back some of the people who follow them: they become friends
    const fans = (await UserFollow.find({ followingId: real._id, followerId: { $in: pool.map((u) => u._id) } }).select("followerId").limit(20).lean()).map((f) => f.followerId);
    const already = new Set((await UserFollow.find({ followerId: real._id }).select("followingId").lean()).map((f) => str(f.followingId)));
    for (const id of sample(fans, 6)) if (!already.has(str(id))) follows.push({ followerId: real._id, followingId: id, createdAt: daysAgo(0, 4) });
    for (const u of sample(pool, 3)) if (!already.has(str(u._id)) && !fans.some((f) => str(f) === str(u._id))) follows.push({ followerId: real._id, followingId: u._id, createdAt: daysAgo(0, 4) });

    const owned = new Set((await UserMedal.find({ userId: real._id }).select("medalId").lean()).map((m) => str(m.medalId)));
    for (const m of sample(medals.filter((m) => !owned.has(str(m._id))), 2)) userMedals.push({ userId: real._id, medalId: m._id, source: "admin", expiresAt: null, isWorn: true, createdAt: daysAgo(0, 3) });

    if (!real.diamonds) {
      await User.updateOne({ _id: real._id }, { $set: { diamonds: 2500 } });
      diamonds.push(real._id);
    }

    //gifts other people sent them in voice rooms: gift wall, supporters, charm
    let received = 0;
    if (gifts.length && rooms.length) {
      for (const sender of sample(pool, 12)) {
        const gift = pick(gifts);
        const giftCount = gift.coin <= 50 ? pick([1, 5, 10]) : 1;
        const at = daysAgo(0, 6);
        received += gift.coin * giftCount;
        histories.push({
          uniqueId: historyId(), type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: real._id, voiceRoomId: pick(rooms)._id,
          giftId: gift._id, giftCoin: gift.coin, giftImage: gift.image || "", giftType: gift.type || 1, giftCount,
          userCoin: gift.coin * giftCount, adminCoin: gift.coin * giftCount, date: dateStr(at), createdAt: at,
        });
      }
      await User.updateOne({ _id: real._id }, { $inc: { charm: received } });
      charm.push({ userId: real._id, amount: received });

      //and a few they sent, so their wealth level and the rankings include them
      let sent = 0;
      for (const receiver of sample(pool, 6)) {
        const gift = pick(gifts);
        const giftCount = gift.coin <= 50 ? pick([5, 10, 99]) : pick([1, 2]);
        const at = daysAgo(0, 6);
        sent += gift.coin * giftCount;
        histories.push({
          uniqueId: historyId(), type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: real._id, receiverUserId: receiver._id, voiceRoomId: pick(rooms)._id,
          giftId: gift._id, giftCoin: gift.coin, giftImage: gift.image || "", giftType: gift.type || 1, giftCount,
          userCoin: gift.coin * giftCount, adminCoin: gift.coin * giftCount, date: dateStr(at), createdAt: at,
        });
      }
      await User.updateOne({ _id: real._id }, { $inc: { wealth: sent } });
      wealth.push({ userId: real._id, amount: sent });
    }

    if (hostsList.length) {
      reports.push({
        reporterId: real._id, reporterRole: "user", targetId: pick(hostsList)._id, targetRole: "host", reason: "Host did not reply after accepting the call.",
        category: "Did not answer", evidenceImage: "", status: 2, proceedAt: daysAgo(0, 1), createdAt: daysAgo(1, 3),
      });
    }

    for (const m of await Moment.find({ userId: real._id, isHidden: false }).select("_id").limit(10).lean()) {
      const likedBy = new Set((await MomentLike.find({ momentId: m._id }).select("userId").lean()).map((l) => str(l.userId)));
      const newLikes = sample(pool.filter((u) => !likedBy.has(str(u._id))), rand(3, 9));
      for (const u of newLikes) likes.push({ momentId: m._id, userId: u._id, createdAt: daysAgo(0, 2) });
      const newComments = sample(pool, rand(1, 3)).map((u) => ({ momentId: m._id, userId: u._id, text: pick(COMMENTS), replyToUserId: null, createdAt: daysAgo(0, 2) }));
      comments.push(...newComments);
      await Moment.updateOne({ _id: m._id }, { $inc: { likeCount: newLikes.length, commentCount: newComments.length } });
      momentCounts.push({ momentId: m._id, likes: newLikes.length, comments: newComments.length });
    }
  }

  await insert(UserFollow, follows);
  await insert(UserMedal, userMedals);
  await insert(History, histories);
  await insert(Report, reports);
  await insert(MomentLike, likes);
  await insert(MomentComment, comments);

  const push = Object.fromEntries(Object.entries(meta.ids).map(([k, v]) => [`ids.${k}`, { $each: v }]));
  await db.collection("seed_meta").updateOne(
    { _id: META_ID },
    { $push: { ...push, realDone: { $each: realUsers.map((u) => u._id) }, realDiamonds: { $each: diamonds }, realCharm: { $each: charm }, realMomentCounts: { $each: momentCounts }, realWealth: { $each: wealth } } },
  );
  console.log(`Real accounts filled: ${realUsers.length}.`);
}

//---------------------------------------------------------------- today (run any day the demo should look busy)
//today's activity for seeded people so the Daily rankings have entries: room gifts, wheel wins and
//recharges (gateway "Demo", so they are easy to tell apart). Recorded for --reset.
async function today() {
  const db = mongoose.connection.db;
  const record = await db.collection("seed_meta").findOne({ _id: META_ID });
  if (!record) {
    console.log("Run the seeder first.");
    return;
  }
  const GameSpin = require("../models/gameSpin.model");
  const ids = (name) => record.ids?.[name] || [];
  const pool = await User.find({ _id: { $in: [...(record.touchedUsers || []), ...ids("users")] }, isBlock: false }).select("_id").lean();
  const rooms = await VoiceRoom.find({ _id: { $in: ids("voicerooms") } }).select("_id").lean();
  const gifts = await db.collection("gifts").find({ isDelete: { $ne: true } }).project({ _id: 1, coin: 1, image: 1, type: 1 }).toArray();
  if (pool.length < 6 || !rooms.length || !gifts.length) {
    console.log("Not enough seeded people, rooms or gifts.");
    return;
  }
  const usedHistoryIds = new Set(await History.distinct("uniqueId"));
  const historyId = () => {
    let id;
    do id = `HIS-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    while (usedHistoryIds.has(id));
    usedHistoryIds.add(id);
    return id;
  };
  const startOfToday = require("moment-timezone")().tz(TZ).startOf("day").valueOf();
  const sinceMidnightMs = Math.max(60000, Date.now() - startOfToday - 60000);
  const at = () => new Date(Date.now() - Math.random() * Math.min(sinceMidnightMs, 6 * 3600 * 1000));
  const histories = [];

  for (let i = 0; i < 40; i++) {
    const [sender, receiver] = sample(pool, 2);
    const gift = pick(gifts);
    const giftCount = gift.coin <= 50 ? pick([5, 10, 99]) : pick([1, 2, 3]);
    const when = at();
    histories.push({
      uniqueId: historyId(), type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, userId: sender._id, receiverUserId: receiver._id, voiceRoomId: pick(rooms)._id,
      giftId: gift._id, giftCoin: gift.coin, giftImage: gift.image || "", giftType: gift.type || 1, giftCount,
      userCoin: gift.coin * giftCount, adminCoin: gift.coin * giftCount, date: dateStr(when), createdAt: when,
    });
  }
  const day = require("moment-timezone")().tz(TZ).format("YYYY-MM-DD");
  const spinners = sample(pool, 20);
  const spunToday = new Set((await GameSpin.find({ userId: { $in: spinners.map((u) => u._id) }, day }).select("userId").lean()).map((g) => str(g.userId)));
  const spins = [];
  for (const u of spinners) {
    const won = pick([10, 20, 50, 100, 200, 500, 1000]);
    const when = at();
    histories.push({ uniqueId: historyId(), type: HISTORY_TYPE.LUCKY_WHEEL, userId: u._id, userCoin: won, date: dateStr(when), createdAt: when });
    if (!spunToday.has(str(u._id))) spins.push({ userId: u._id, day, spins: rand(1, 3), coinsWon: won, createdAt: when });
  }
  for (const u of sample(pool, 12)) {
    const coins = pick([1200, 3200, 7000, 15000]);
    const when = at();
    histories.push({ uniqueId: historyId(), type: HISTORY_TYPE.COIN_PLAN_PURCHASE, userId: u._id, userCoin: coins, price: 0, paymentGateway: "Demo", date: dateStr(when), createdAt: when });
  }
  await insert(History, histories);
  await insert(GameSpin, spins);
  const push = Object.fromEntries(Object.entries(meta.ids).map(([k, v]) => [`ids.${k}`, { $each: v }]));
  await db.collection("seed_meta").updateOne({ _id: META_ID }, { $push: push });
  console.log(`Today's activity added for ${day}.`);
}

(async () => {
  try {
    await mongoose.connect(process.env.MongoDb_Connection_String, { serverSelectionTimeoutMS: 10000 });
    if (process.argv.includes("--reset")) await reset();
    else if (process.argv.includes("--extras")) await extras();
    else if (process.argv.includes("--real")) await realAccounts();
    else if (process.argv.includes("--today")) await today();
    else await seed();
  } catch (error) {
    //partial inserts are still recorded so --reset can clean them up
    if (Object.keys(meta.ids).length) {
      const push = Object.fromEntries(Object.entries(meta.ids).map(([k, v]) => [`ids.${k}`, { $each: v }]));
      //--extras adds to the existing record; a failed first run writes a new one
      const update = ["--extras", "--real", "--today"].some((flag) => process.argv.includes(flag)) ? { $push: push } : { $set: { createdAt: new Date(), ...meta, failed: true } };
      await mongoose.connection.db.collection("seed_meta").updateOne({ _id: META_ID }, update, { upsert: true }).catch(() => {});
    }
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
})();
