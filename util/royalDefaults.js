const MembershipTier = require("../models/membershipTier.model");
const Medal = require("../models/medal.model");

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

//inserts defaults only when the collections are empty (never overwrites admin changes)
module.exports = async () => {
  if ((await MembershipTier.countDocuments()) === 0) {
    await MembershipTier.insertMany([
      ...NOBILITY.map((t) => ({ ...t, type: "nobility", durationDays: 30, dailyCoins: 0 })),
      ...SVIP.map((t) => ({ ...t, type: "svip", durationDays: 30 })),
    ]);
    console.log("Default nobility and SVIP plans created.");
  }
  if ((await Medal.countDocuments()) === 0) {
    await Medal.insertMany(MEDALS);
    console.log("Default medals created.");
  }
};
