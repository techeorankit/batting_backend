//Admin tools for one user: edit the profile (name, gender, bio, country …) and reset parts of the user's data.
const crypto = require("crypto");
const mongoose = require("mongoose");

const User = require("../models/user.model");
const VoiceRoom = require("../models/voiceRoom.model");
const History = require("../models/history.model");
const generateHistoryUniqueId = require("./generateHistoryUniqueId");
const { HISTORY_TYPE } = require("../types/constant");

class UserAdminError extends Error {}

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
//🇮🇳 from "IN" (what the app stores as countryFlagImage)
const flagOf = (code) => String.fromCodePoint(...code.split("").map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));

/** country from an ISO code: { country: "india", countryCode: "IN", countryFlagImage: "🇮🇳" } */
const countryOf = (code) => {
  const cc = clean(code, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new UserAdminError("Choose a valid country.");
  const name = regionNames.of(cc);
  if (!name || name === cc) throw new UserAdminError("Choose a valid country.");
  return { country: name.toLowerCase(), countryCode: cc, countryFlagImage: flagOf(cc) };
};

const PROFILE_FIELDS = "_id name gender bio selfIntro age image uniqueId specialId country countryCode countryFlagImage coin diamonds wealth charm isBlock";

const editUser = async ({ userId, fields = {} }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new UserAdminError("Invalid user.");
  const set = {};
  if (fields.name !== undefined) {
    const name = clean(fields.name, 30);
    if (name.length < 1) throw new UserAdminError("Name cannot be empty.");
    set.name = name;
  }
  if (fields.gender !== undefined) {
    const g = clean(fields.gender, 10).toLowerCase();
    if (!["male", "female", "other"].includes(g)) throw new UserAdminError("Choose male, female or other.");
    set.gender = g;
  }
  if (fields.bio !== undefined) set.bio = clean(fields.bio, 200);
  if (fields.selfIntro !== undefined) set.selfIntro = clean(fields.selfIntro, 200);
  if (fields.age !== undefined && fields.age !== "") {
    const age = Math.round(Number(fields.age));
    if (!Number.isFinite(age) || age < 13 || age > 100) throw new UserAdminError("Age must be 13 to 100.");
    set.age = age;
  }
  if (fields.countryCode) Object.assign(set, countryOf(fields.countryCode));
  if (!Object.keys(set).length) throw new UserAdminError("Nothing to change.");
  const user = await User.findByIdAndUpdate(userId, { $set: set }, { new: true, projection: PROFILE_FIELDS }).lean();
  if (!user) throw new UserAdminError("User not found.");
  return { user, changed: Object.keys(set) };
};

//what can be reset and the fields it clears
const RESET_PARTS = {
  coins: { label: "Wallet coins", set: { coin: 0 } },
  diamonds: { label: "Diamonds & crystals", set: { diamonds: 0, crystals: 0 } },
  levels: { label: "Wealth & charm levels", set: { wealth: 0, charm: 0, spentCoins: 0, rechargedCoins: 0 } },
  profile: { label: "Profile (name, photo, bio)", set: { bio: "", selfIntro: "", image: "" } }, //name set per user below
  password: { label: "Account password", set: { passwordHash: "", passwordSetAt: null } },
};

/** Clears the chosen parts; wallet coins taken are logged in the user's coin history. */
const resetUserData = async ({ userId, parts = [], note = "" }) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) throw new UserAdminError("Invalid user.");
  const chosen = [...new Set((Array.isArray(parts) ? parts : [parts]).filter((p) => RESET_PARTS[p]))];
  if (!chosen.length) throw new UserAdminError("Choose what to reset.");
  const user = await User.findById(userId).select("_id uniqueId coin").lean();
  if (!user) throw new UserAdminError("User not found.");
  const set = Object.assign({}, ...chosen.map((p) => RESET_PARTS[p].set));
  if (chosen.includes("profile")) set.name = `Dream${user.uniqueId || ""}`.slice(0, 30);
  //the previous wallet value comes back from the same write, so a gift sent meanwhile is not lost from the log
  const before = await User.findOneAndUpdate({ _id: userId }, { $set: set }, { new: false, projection: { coin: 1 } }).lean();
  const taken = chosen.includes("coins") ? before?.coin || 0 : 0;
  if (taken > 0) {
    await History.create({
      uniqueId: await generateHistoryUniqueId(),
      type: HISTORY_TYPE.ADMIN_DEDUCT_COIN,
      userId,
      userCoin: taken,
      reason: (clean(note, 200) || "Data reset by admin").slice(0, 200),
      date: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
    });
  }
  return { reset: chosen, coinsTaken: taken, user: await User.findById(userId).select(PROFILE_FIELDS).lean() };
};

/**
 * Resets the chosen parts (all by default) of every real user (the demo rooms' cast is left alone). Each user is
 * updated on its own so the coins taken are exact; they are logged in each user's coin history.
 */
const resetAllUsers = async ({ parts = Object.keys(RESET_PARTS), note = "" } = {}) => {
  const chosen = [...new Set((Array.isArray(parts) ? parts : [parts]).filter((p) => RESET_PARTS[p]))];
  if (!chosen.length) throw new UserAdminError("Choose what to reset.");
  const base = Object.assign({}, ...chosen.map((p) => RESET_PARTS[p].set));
  const reason = (clean(note, 200) || "Data reset for all users by admin").slice(0, 200);
  const date = new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
  const demo = (await VoiceRoom.find({ isDemo: true }).select("+demoCast").lean()).flatMap((r) => (r.demoCast || []).map((c) => c.userId)).filter(Boolean);
  const ids = await User.find({ _id: { $nin: demo } }).distinct("_id");
  let users = 0;
  let coinsTaken = 0;
  //a few users at a time, each with its own write
  for (let i = 0; i < ids.length; i += 25) {
    const logs = [];
    await Promise.all(
      ids.slice(i, i + 25).map(async (id) => {
        const set = { ...base };
        if (chosen.includes("profile")) {
          const u = await User.findById(id).select("uniqueId").lean();
          set.name = `Dream${u?.uniqueId || ""}`.slice(0, 30);
        }
        const before = await User.findOneAndUpdate({ _id: id }, { $set: set }, { new: false, projection: { coin: 1 } }).lean();
        if (!before) return;
        users++;
        const taken = chosen.includes("coins") ? before.coin || 0 : 0;
        if (taken > 0) {
          coinsTaken += taken;
          logs.push({ uniqueId: `HIS-R${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, type: HISTORY_TYPE.ADMIN_DEDUCT_COIN, userId: id, userCoin: taken, reason, date });
        }
      }),
    );
    if (logs.length) await History.insertMany(logs, { ordered: false });
  }
  return { reset: chosen, users, coinsTaken };
};

module.exports = { UserAdminError, RESET_PARTS, countryOf, editUser, resetUserData, resetAllUsers };
