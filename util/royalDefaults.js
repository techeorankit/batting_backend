const MembershipTier = require("../models/membershipTier.model");
const Medal = require("../models/medal.model");
const StoreItem = require("../models/storeItem.model");
const User = require("../models/user.model");
const Banner = require("../models/banner.model");
const fs = require("fs");
const path = require("path");

const NOBLE_PRIVILEGES = ["Nameplate", "Noble medal", "Exclusive list", "Special mini card", "Top on the active user list", "Exclusive mic sound wave"];

//Prices follow the client references (Earl 560,000 … Emperor 8,960,000 coins / 30 days); everything is editable in the admin panel.
const NOBILITY = [
  { level: 1, name: "Earl", price: 560000, privileges: NOBLE_PRIVILEGES.slice(0, 3) },
  { level: 2, name: "Marquis", price: 1120000, privileges: NOBLE_PRIVILEGES.slice(0, 4) },
  { level: 3, name: "Duke", price: 2240000, privileges: NOBLE_PRIVILEGES.slice(0, 5) },
  { level: 4, name: "King", price: 4480000, privileges: NOBLE_PRIVILEGES },
  { level: 5, name: "Emperor", price: 8960000, privileges: [...NOBLE_PRIVILEGES, "Anti-ban text", "Anti-add blacklist", "Moving personal picture"] },
];

//daily coins are kept well below price / 30 so a membership never pays for itself
const SVIP = [
  { level: 1, name: "SVIP 1", price: 300000, dailyCoins: 5000, privileges: ["Special ID", "SVIP badge", "Free daily coins", "Frame"] },
  { level: 2, name: "SVIP 2", price: 600000, dailyCoins: 10000, privileges: ["Special ID", "SVIP badge", "Free daily coins", "Frame", "Car", "Entry effect"] },
  { level: 3, name: "SVIP 3", price: 1200000, dailyCoins: 20000, privileges: ["Special ID", "SVIP badge", "Free daily coins", "Frame", "Car", "Entry effect", "Chat bubble"] },
];

const MEDALS = [
  { name: "Check-in 7 days", category: "mission", metric: "checkin_days", threshold: 7, sort: 1 },
  { name: "Gift Collector", category: "mission", metric: "gift_coins_received", threshold: 10000, sort: 2 },
  { name: "Wealth Level", category: "mission", metric: "gift_coins_sent", threshold: 10000, sort: 3 },
  { name: "First Recharge", category: "special", metric: "recharge_coins", threshold: 1, sort: 1 },
  { name: "Room Star", category: "activity", metric: "voice_room_gifts", threshold: 50, sort: 1 },
  { name: "Moment Creator", category: "activity", metric: "moments_posted", threshold: 10, sort: 2 },
  { name: "Popular", category: "activity", metric: "followers", threshold: 50, sort: 3 },
];

//Mall special IDs (the app draws the ID plate; the price follows how "pretty" the number is)
const SPECIAL_IDS = [
  ["8888", 2000000], ["6666", 1500000], ["9999", 1500000], ["5201314", 1314000], ["888888", 999000], ["666666", 888000],
  ["999999", 888000], ["168168", 520000], ["520520", 520000], ["123456", 300000], ["100000", 300000], ["777777", 300000],
];

//inserts defaults only when the collections are empty (never overwrites admin changes)
module.exports = async () => {
  if ((await MembershipTier.countDocuments()) === 0) {
    await MembershipTier.insertMany([
      ...NOBILITY.map((t) => ({ ...t, type: "nobility", durationDays: 30, dailyCoins: 0 })),
      ...SVIP.map((t) => ({ ...t, type: "svip", durationDays: 30 })),
    ]);
    console.log("Default nobility and SVIP plans created.");
  }
  if (!(await StoreItem.exists({ category: "special_id" }))) {
    const used = new Set((await User.find({ $or: [{ uniqueId: { $in: SPECIAL_IDS.map(([id]) => id) } }, { specialId: { $in: SPECIAL_IDS.map(([id]) => id) } }] }).select("uniqueId specialId").lean()).flatMap((u) => [u.uniqueId, u.specialId]));
    const items = SPECIAL_IDS.filter(([id]) => !used.has(id)).map(([name, price], i) => ({ category: "special_id", name, price, durationDays: 30, isFeatured: i < 3, sort: i }));
    if (items.length) await StoreItem.insertMany(items);
    console.log(`Default special IDs created: ${items.length}`);
  }
  if ((await Medal.countDocuments()) === 0) {
    await Medal.insertMany(MEDALS);
    console.log("Default medals created.");
  }
  //the Party banner the app shipped with becomes the first banner, so the admin sees and can replace it
  if ((await Banner.countDocuments()) === 0) {
    const rel = "storage/banners/party-default.jpg";
    const dest = path.join(__dirname, "..", rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) fs.copyFileSync(path.join(__dirname, "../assets/banners/party-default.jpg"), dest);
    await Banner.create({ placements: ["party"], title: "Live chat room", image: rel, sort: 0 });
    console.log("Default Party banner created.");
  }
  //banners saved before placements / dates existed: their single placement becomes the list, no expiry
  await Banner.updateMany({ placements: { $exists: false } }, [{ $set: { placements: [{ $ifNull: ["$placement", "party"] }], startAt: { $ifNull: ["$startAt", "$createdAt"] }, endAt: null } }, { $unset: "placement" }]);
};
