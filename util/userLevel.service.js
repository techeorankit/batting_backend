//Wealth & Charm levels (admin): the Send (wealth = coins given) and Receive (charm = gift value received) level curves, the
//badge of each band of levels, the text of the Level page, and raising / lowering one user's level. The app reads the settings
//and works out the levels shown on profiles, chats and rankings.
const mongoose = require("mongoose");

const User = require("../models/user.model");
const { getConfig, updateConfig } = require("./royalConfig");

class UserLevelError extends Error {}

const TRACKS = { send: "wealth", receive: "charm" };
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const HEX = /^#[0-9a-f]{6}$/i;

//the badge colours the app used before (one pair per 10 levels)
const SEND_COLORS = [
  ["#43E97B", "#1FAF6A"], ["#3EDB8E", "#13A085"], ["#2FD4A0", "#0E9A80"], ["#20C997", "#0B8F6E"], ["#8EC5FF", "#4A7BEA"], ["#7FB0FF", "#3C64DC"], ["#6A9CFF", "#2F53CF"],
  ["#4F8BFF", "#2340B8"], ["#6EE7F9", "#1E9FD8"], ["#5AD8F5", "#1687C4"], ["#A48BFF", "#5B3CE0"], ["#9C7BFF", "#4B2FD0"], ["#FFD54F", "#F57C00"],
];
const RECEIVE_COLORS = [
  ["#FFD180", "#D99A2B"], ["#FFC46B", "#D28A1C"], ["#FFB74D", "#CC7A12"], ["#FFA94D", "#C56A0A"], ["#D6A4FF", "#9B5DE5"], ["#CB94FF", "#8E4BDB"], ["#C084FC", "#8338D6"],
  ["#B57BFF", "#7A2FD0"], ["#8FD3FF", "#3E8DF0"], ["#7CC6FF", "#2F7BE6"], ["#6FB8FF", "#3C5BEF"], ["#7A9BFF", "#4B3FE6"], ["#A08BFF", "#5A2FD6"],
];
const bandsOf = (colors, max) =>
  colors.map(([a, b], i) => ({ from: i * 10 + 1, to: Math.min(max, i * 10 + 10), colorA: a, colorB: b, name: "", icon: "" })).filter((x) => x.from <= max);

const DEFAULTS = {
  send: {
    title: "Wealth",
    base: 500,
    power: 2,
    maxLevel: 122,
    description: ["Send gifts: 1 Gold coin = 1 Experience", "The icon will be displayed on public chat and profile", "The higher the level, the cooler the icons and effects"],
    bands: bandsOf(SEND_COLORS, 122),
  },
  receive: {
    title: "Charm",
    base: 500,
    power: 2,
    maxLevel: 122,
    description: ["Receive gifts: 1 coin of gift value = 1 Experience", "The icon will be displayed on public chat and profile", "The higher the level, the cooler the icons and effects"],
    bands: bandsOf(RECEIVE_COLORS, 122),
  },
};

/** EXP needed for a level: base × level^power */
const thresholdOf = (t, level) => (level <= 0 ? 0 : Math.round(t.base * Math.pow(level, t.power)));
/** the level of an EXP amount (highest level whose threshold is reached, up to the max) */
const levelOf = (t, exp) => {
  if (!(exp > 0)) return 0;
  let lo = 0;
  let hi = t.maxLevel;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (thresholdOf(t, mid) <= exp) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/** the settings of both tracks (saved values over the defaults) */
const settings = async () => {
  const saved = (await getConfig()).userLevels || {};
  return Object.fromEntries(Object.keys(TRACKS).map((k) => [k, { ...DEFAULTS[k], ...(saved[k] || {}) }]));
};

const num = (v, name, min, max) => {
  const n = Number(v);
  if (v === "" || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) throw new UserLevelError(`${name} must be from ${min} to ${max}.`);
  return n;
};

/** saves one track; bands must cover levels 1 → max without gaps or overlaps */
const save = async (track, body = {}) => {
  if (!TRACKS[track]) throw new UserLevelError("Choose Send or Receive.");
  const current = (await settings())[track];
  const maxLevel = Math.round(num(body.maxLevel ?? current.maxLevel, "Max level", 1, 500));
  const t = {
    title: clean(body.title ?? current.title, 20) || DEFAULTS[track].title,
    base: Math.round(num(body.base ?? current.base, "Base EXP", 1, 1e9)),
    power: Math.round(num(body.power ?? current.power, "Power", 1, 4) * 100) / 100,
    maxLevel,
    description: (Array.isArray(body.description) ? body.description : current.description).map((l) => clean(l, 200)).filter(Boolean).slice(0, 10),
    bands: (Array.isArray(body.bands) ? body.bands : current.bands).map((b, i) => {
      const at = `Band ${i + 1}`;
      const band = {
        from: Math.round(num(b.from, `${at}: from`, 1, maxLevel)),
        to: Math.round(num(b.to, `${at}: to`, 1, maxLevel)),
        colorA: HEX.test(b.colorA) ? b.colorA : "#43E97B",
        colorB: HEX.test(b.colorB) ? b.colorB : "#1FAF6A",
        name: clean(b.name, 20),
        icon: clean(b.icon, 300),
      };
      if (band.to < band.from) throw new UserLevelError(`${at}: "to" must not be below "from".`);
      return band;
    }),
  };
  if (thresholdOf(t, maxLevel) > 1e15) throw new UserLevelError("The top level needs too much EXP; lower the base, power or max level.");
  const sorted = [...t.bands].sort((a, b) => a.from - b.from);
  if (!sorted.length) throw new UserLevelError("Add at least one band.");
  let next = 1;
  for (const b of sorted) {
    if (b.from !== next) throw new UserLevelError(b.from > next ? `Levels ${next}–${b.from - 1} have no band.` : `Band ${b.from}–${b.to} overlaps another band.`);
    next = b.to + 1;
  }
  if (next <= maxLevel) throw new UserLevelError(`Levels ${next}–${maxLevel} have no band.`);
  t.bands = sorted;
  const all = (await getConfig()).userLevels || {};
  await updateConfig({ userLevels: { ...all, [track]: t } });
  return t;
};

const reset = async (track) => {
  if (!TRACKS[track]) throw new UserLevelError("Choose Send or Receive.");
  const all = { ...((await getConfig()).userLevels || {}) };
  delete all[track];
  await updateConfig({ userLevels: all });
  return DEFAULTS[track];
};

// ───────── Users ─────────

const userCols = "_id name image uniqueId specialId wealth charm";
const withLevels = (u, s) => ({ ...u, sendLevel: levelOf(s.send, u.wealth || 0), receiveLevel: levelOf(s.receive, u.charm || 0) });

const findUser = async (dreamId) => {
  const id = clean(dreamId, 30);
  if (!id) throw new UserLevelError("Enter a Dream ID.");
  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select(userCols).lean();
  if (!user) throw new UserLevelError("No user with this Dream ID.");
  return withLevels(user, await settings());
};

/** top users of a track with their levels */
const top = async (track = "send", limit = 20) => {
  if (!TRACKS[track]) throw new UserLevelError("Choose Send or Receive.");
  const s = await settings();
  const list = await User.find({ [TRACKS[track]]: { $gt: 0 } }).sort({ [TRACKS[track]]: -1 }).limit(Math.min(100, Math.max(1, parseInt(limit, 10) || 20))).select(userCols).lean();
  return list.map((u) => withLevels(u, s));
};

/**
 * Changes one user's EXP: mode level (exactly the EXP of that level), add, subtract or set (EXP).
 * Wealth also orders the wealth ranking, so the ranking follows.
 */
const adjust = async ({ dreamId, track, mode, value }) => {
  if (!TRACKS[track]) throw new UserLevelError("Choose Send or Receive.");
  const user = await findUser(dreamId);
  const s = (await settings())[track];
  const field = TRACKS[track];
  const now = user[field] || 0;
  let next;
  if (mode === "level") next = thresholdOf(s, Math.round(num(value, "Level", 0, s.maxLevel)));
  else {
    const v = Math.round(num(value, "EXP", 0, 1e15));
    next = mode === "add" ? now + v : mode === "subtract" ? Math.max(0, now - v) : mode === "set" ? v : null;
    if (next === null) throw new UserLevelError("Choose level, add, take or set.");
  }
  await User.updateOne({ _id: user._id }, { $set: { [field]: next } });
  return { user: await findUser(user.uniqueId), before: now, after: next };
};

module.exports = { UserLevelError, TRACKS, DEFAULTS, thresholdOf, levelOf, settings, save, reset, findUser, top, adjust, oid: (v) => mongoose.Types.ObjectId.isValid(v) };
