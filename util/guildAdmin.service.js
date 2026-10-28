//Admin "Guild" pages: guilds are the app's agencies (Family + FamilyMember); members are their anchors.
//Guild information · Guild members · Anchor operation record · Guild anchor daily reward record (a report of gift income).
const crypto = require("crypto");
const mongoose = require("mongoose");

const Family = require("../models/family.model");
const FamilyMember = require("../models/familyMember.model");
const FamilyApplication = require("../models/familyApplication.model");
const GuildLog = require("../models/guildLog.model");
const User = require("../models/user.model");
const History = require("../models/history.model");
const { HISTORY_TYPE } = require("../types/constant");
const { guildLog } = require("./guildLog");
const { getConfig } = require("./royalConfig");
const generateAgencyCode = require("./generateAgencyCode");
const Agency = require("../models/agency.model");
const Host = require("../models/host.model");

class GuildError extends Error {}

const USER_FIELDS = "_id name image uniqueId specialId identity";
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const paging = (q) => {
  const start = Math.max(1, parseInt(q.start, 10) || 1);
  const limit = Math.min(5000, Math.max(1, parseInt(q.limit, 10) || 10)); //export asks for many rows at once
  return { start, limit, skip: (start - 1) * limit };
};
const idOf = (u) => u?.specialId || u?.uniqueId || "";
//guild level from the coins its members gifted (same curve as room levels)
const levelOf = (contribution) => Math.min(99, Math.floor(Math.sqrt(Math.max(0, Number(contribution) || 0) / 1000)));
//day boundaries in India, the app's day
const IST = 5.5 * 3600 * 1000;
const dayStart = (v) => {
  const d = new Date(new Date(v).getTime() + IST);
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() - IST);
};
const range = (from, to) => {
  const out = {};
  if (from && !Number.isNaN(new Date(from).getTime())) out.$gte = dayStart(from);
  if (to && !Number.isNaN(new Date(to).getTime())) out.$lt = new Date(dayStart(to).getTime() + 24 * 3600 * 1000);
  return Object.keys(out).length ? out : null;
};
const findUser = async (dreamId) => {
  const id = clean(dreamId, 20);
  return id ? User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select(USER_FIELDS).lean() : null;
};
const findGuild = async (key) => {
  const k = clean(key, 40);
  if (!k) return null;
  const or = [{ familyId: k }];
  if (mongoose.Types.ObjectId.isValid(k)) or.push({ _id: k });
  return Family.findOne({ $or: or, isDisbanded: false }).lean();
};
const newGuildCode = async () => {
  for (let i = 0; i < 20; i++) {
    const id = String(crypto.randomInt(100000, 999999));
    if (!(await Family.exists({ familyId: id }))) return id;
  }
  throw new Error("Could not generate a guild id");
};

// ───────── Guild information ─────────
//Every agency (the Agency page) is listed with its guild page in the app (Family), plus guilds made in the app
//that have no agency. A row's kind says which: "agency" rows act on the agency and its guild together.

const familyOf = (agencyId) => Family.findOne({ agencyId, isDisbanded: false }).sort({ createdAt: -1 });

/** filters: guildId (guild id or agency code), name, ownerDream, isBlock, q (any of them) */
const guilds = async (q = {}) => {
  const { limit, skip } = paging(q);
  const code = clean(q.guildId, 20);
  const name = clean(q.name, 30);
  const match = {};
  if (code) match.$or = [{ guildId: code }, { agencyCode: code }];
  if (name) match.name = { $regex: escape(name), $options: "i" };
  if (clean(q.ownerDream, 20)) match.ownerId = (await findUser(q.ownerDream))?._id || null;
  if (q.isBlock === "true" || q.isBlock === "false") match.isBlock = q.isBlock === "true";
  //one box for pickers: name, guild id, agency code or owner Dream ID
  const any = clean(q.q, 30);
  if (any) {
    const or = [{ name: { $regex: escape(any), $options: "i" } }, { guildId: any }, { agencyCode: { $regex: `^${escape(any)}`, $options: "i" } }];
    const who = await findUser(any);
    if (who) or.push({ ownerId: who._id });
    match.$and = [{ $or: or }];
  }
  const page = [{ $match: match }, { $sort: { createdAt: -1, _id: -1 } }];
  const fromAgencies = [
    {
      $lookup: {
        from: Family.collection.name,
        let: { a: "$_id" },
        pipeline: [{ $match: { $expr: { $and: [{ $eq: ["$agencyId", "$$a"] }, { $eq: ["$isDisbanded", false] }] } } }, { $sort: { createdAt: -1 } }, { $limit: 1 }, { $project: { familyId: 1, ownerId: 1 } }],
        as: "f",
      },
    },
    { $set: { f: { $first: "$f" } } },
    { $project: { kind: { $literal: "agency" }, familyRef: "$f._id", guildId: { $ifNull: ["$f.familyId", "$agencyCode"] }, agencyCode: 1, name: 1, ownerId: { $ifNull: ["$f.ownerId", "$ownerUserId"] }, isBlock: { $ifNull: ["$isBlock", false] }, createdAt: 1 } },
    ...page,
  ];
  const fromGuilds = [
    { $match: { isDisbanded: false } },
    { $lookup: { from: Agency.collection.name, localField: "agencyId", foreignField: "_id", as: "a" } },
    { $match: { a: { $size: 0 } } },
    { $project: { kind: { $literal: "guild" }, familyRef: "$_id", guildId: "$familyId", agencyCode: { $literal: "" }, name: 1, ownerId: 1, isBlock: { $literal: false }, createdAt: 1 } },
    ...page,
  ];
  //both sources sorted by date, merged here
  const take = skip + limit;
  const count = (model, p) => model.aggregate([...p, { $count: "n" }]).then((r) => r[0]?.n || 0);
  const [agencyRows, guildRows, agencyTotal, guildTotal] = await Promise.all([
    Agency.aggregate([...fromAgencies, { $limit: take }]),
    Family.aggregate([...fromGuilds, { $limit: take }]),
    count(Agency, fromAgencies),
    count(Family, fromGuilds),
  ]);
  const merged = [...agencyRows, ...guildRows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt) || String(b._id).localeCompare(String(a._id))).slice(skip, take);

  const agencyIds = merged.filter((r) => r.kind === "agency").map((r) => r._id);
  const [fams, ags, owners, hosts] = await Promise.all([
    Family.find({ _id: { $in: merged.map((r) => r.familyRef).filter(Boolean) } }).select("image announcement memberCount maxMembers contribution exp familyType").lean(),
    Agency.find({ _id: { $in: agencyIds } }).select("-password").lean(),
    User.find({ _id: { $in: merged.map((r) => r.ownerId).filter(Boolean) } }).select(USER_FIELDS).lean(),
    //the Agency page counts approved, real hosts
    Host.aggregate([{ $match: { agencyId: { $in: agencyIds }, status: 2, isFake: false } }, { $group: { _id: "$agencyId", n: { $sum: 1 } } }]),
  ]);
  const byId = (list) => new Map(list.map((x) => [String(x._id), x]));
  const [famMap, agMap, ownerMap, hostMap] = [byId(fams), byId(ags), byId(owners), byId(hosts)];
  const levelSvc = require("./familyLevel.service");
  const levelList = await levelSvc.levels();
  return {
    total: agencyTotal + guildTotal,
    rows: merged.map((r) => {
      const f = r.familyRef ? famMap.get(String(r.familyRef)) : null;
      const a = r.kind === "agency" ? agMap.get(String(r._id)) : null;
      const owner = r.ownerId ? ownerMap.get(String(r.ownerId)) || null : null;
      return {
        _id: r._id,
        kind: r.kind,
        familyId: r.guildId,
        agencyCode: r.agencyCode || "",
        hasGuild: Boolean(f),
        name: r.name,
        image: f?.image || a?.image || "",
        announcement: f?.announcement || "",
        memberCount: f ? f.memberCount : (a?.memberUserIds?.length || 0) + (a?.ownerUserId ? 1 : 0),
        maxMembers: f?.maxMembers || 0,
        level: levelOf(f?.contribution),
        exp: f?.exp || 0,
        familyType: f?.familyType || "voice",
        levelName: f ? levelSvc.infoOf(f.exp || 0, levelList).level?.name || "" : "",
        isBlock: Boolean(a?.isBlock),
        //the Agency page's own fields
        commission: a?.commission || 0,
        email: a?.email || "",
        countryCode: a?.countryCode || 0,
        mobileNumber: a?.mobileNumber || 0,
        whatsapp: a?.whatsapp || "",
        country: a?.country || "",
        countryFlagImage: a?.countryFlagImage || "",
        description: a?.description || "",
        totalHosts: hostMap.get(String(r._id))?.n || 0,
        hostCoins: a?.hostCoins || 0,
        totalEarnings: a?.totalEarnings || 0,
        netAvailableEarnings: a?.netAvailableEarnings || 0,
        owner,
        ownerDream: idOf(owner),
        createdAt: r.createdAt,
      };
    }),
  };
};

/**
 * New guild from the panel: an agency (shown on the Agency page) with its guild page in the app, owned by a user
 * who is in no guild yet. maxMembers is optional (the panel no longer asks for it).
 */
const createGuild = async ({ actor, ownerDream, name, announcement, image, maxMembers, familyType }) => {
  const owner = await findUser(ownerDream);
  if (!owner) throw new GuildError("No user with this Dream ID.");
  const title = clean(name, 30);
  if (title.length < 2) throw new GuildError("Guild name must have at least 2 characters.");
  if (await FamilyMember.exists({ userId: owner._id })) throw new GuildError("This user is already in a guild.");
  if (await Agency.exists({ ownerUserId: owner._id })) throw new GuildError("This user already owns an agency.");
  const max = Math.min(500, Math.max(2, parseInt(maxMembers, 10) || 500));
  const [cfg, full] = await Promise.all([getConfig(), User.findById(owner._id).select("country").lean()]);
  const photo = image || owner.image || "";
  const agency = await Agency.create({
    agencyCode: await generateAgencyCode(),
    name: title,
    ownerUserId: owner._id,
    memberUserIds: [],
    commissionType: 1,
    commission: cfg.bdAgencyCommission ?? 10,
    image: photo,
    country: String(full?.country || "").toLowerCase(),
    description: "Created in the admin panel (Guild)",
  });
  let family = null;
  try {
    family = await Family.create({ familyId: await newGuildCode(), name: title, announcement: clean(announcement, 300), image: photo, ownerId: owner._id, agencyId: agency._id, maxMembers: max, familyType: familyType === "live" ? "live" : "voice" });
    await FamilyMember.create({ familyId: family._id, userId: owner._id, role: "owner" });
  } catch (error) {
    if (family) await Family.deleteOne({ _id: family._id });
    await Agency.deleteOne({ _id: agency._id });
    if (error?.code === 11000) throw new GuildError("This user is already in a guild.");
    throw error;
  }
  await User.updateOne({ _id: owner._id }, { $set: { familyId: family._id } });
  await require("./familyLevel.service").syncCap(family._id);
  await guildLog({ family, agency, users: owner._id, type: "create", operator: actor, detail: `guild and agency ${agency.agencyCode} created, as owner · Guild information` });
  return { ...family.toObject(), agencyCode: agency.agencyCode };
};

/** Agency page fields an agency row can change here (login email and password stay on the Agency page). */
const applyAgencyFields = (agency, f) => {
  if (f.commission !== undefined && String(f.commission).trim() !== "") {
    const c = Number(f.commission);
    if (!Number.isFinite(c) || c <= 0 || c > 100) throw new GuildError("Commission must be more than 0 and at most 100.");
    agency.commission = c;
  }
  if (f.countryCode !== undefined && String(f.countryCode).trim() !== "") {
    const cc = parseInt(String(f.countryCode).replace(/\D/g, ""), 10);
    if (!Number.isFinite(cc) || cc <= 0 || cc > 9999) throw new GuildError("Enter a valid country code.");
    agency.countryCode = cc;
  }
  if (f.mobileNumber !== undefined && String(f.mobileNumber).trim() !== "") {
    const digits = String(f.mobileNumber).replace(/\D/g, "");
    if (digits.length < 5 || digits.length > 15) throw new GuildError("Enter a valid mobile number.");
    agency.mobileNumber = Number(digits);
  }
  if (f.whatsapp !== undefined) {
    const w = clean(f.whatsapp, 25);
    if (w && !/^\+?[0-9 \-]{7,20}$/.test(w)) throw new GuildError("Enter a valid WhatsApp number.");
    agency.whatsapp = w;
  }
  if (f.country !== undefined && clean(f.country, 60)) agency.country = clean(f.country, 60).toLowerCase();
  if (f.countryFlagImage !== undefined && clean(f.countryFlagImage, 300)) agency.countryFlagImage = clean(f.countryFlagImage, 300);
  if (f.description !== undefined) agency.description = clean(f.description, 500);
};

/** Enable / disable (block) an agency, as on the Agency page. */
const setBlock = async ({ actor, id, isBlock, from = "Guild information" }) => {
  const agency = await Agency.findById(mongoose.Types.ObjectId.isValid(id) ? id : null);
  if (!agency) throw new GuildError("Agency not found.");
  const before = Boolean(agency.isBlock);
  agency.isBlock = isBlock === undefined ? !agency.isBlock : isBlock === true || isBlock === "true";
  await agency.save();
  if (before !== agency.isBlock) {
    const family = await familyOf(agency._id);
    await guildLog({ family: family?.toObject() || null, agency, type: agency.isBlock ? "disable" : "enable", operator: actor, detail: `${agency.isBlock ? "disabled (blocked)" : "enabled"} · ${from}` });
  }
  return { _id: agency._id, name: agency.name, isBlock: agency.isBlock };
};

//what an edit changed, for the operation record: "name: A → B · commission %: 10 → 15 · photo changed"
const EDIT_LABELS = { name: "name", image: "photo", announcement: "announcement", maxMembers: "max members", familyType: "type", commission: "commission %", countryCode: "country code", mobileNumber: "mobile", whatsapp: "WhatsApp", country: "country", description: "description" };
const snapshot = (agency, family) => ({
  name: agency?.name ?? family?.name ?? "",
  image: family?.image || agency?.image || "",
  announcement: family?.announcement ?? "",
  maxMembers: family?.maxMembers ?? "",
  familyType: family?.familyType ?? "",
  commission: agency?.commission ?? "",
  countryCode: agency?.countryCode ?? "",
  mobileNumber: agency?.mobileNumber ?? "",
  whatsapp: agency?.whatsapp ?? "",
  country: agency?.country ?? "",
  description: agency?.description ?? "",
});
const shown = (v) => (String(v ?? "") === "" || String(v) === "0" ? "—" : String(v).slice(0, 40));
const describeChanges = (a, b) =>
  Object.keys(EDIT_LABELS)
    .filter((k) => String(a[k] ?? "") !== String(b[k] ?? ""))
    .map((k) => (k === "image" ? "photo changed" : `${EDIT_LABELS[k]}: ${shown(a[k])} → ${shown(b[k])}`))
    .join(" · ");

/** Agency page edits are recorded too: before = agencySnapshot(agency) taken before the change. */
const agencySnapshot = (agency) => snapshot(agency, null);
const recordAgencyEdit = async ({ actor, before, agency, from = "Agency page" }) => {
  const changes = describeChanges(before, agencySnapshot(agency));
  if (!changes) return;
  const family = await familyOf(agency._id);
  await guildLog({ family: family?.toObject() || null, agency, type: "edit", operator: actor, detail: `${changes} · ${from}` });
};

/** Revise name / photo (announcement and max members still accepted). An agency row updates its guild too. */
const reviseGuild = async ({ actor, id, kind, name, announcement, image, maxMembers, agencyFields = {} }) => {
  const oid = mongoose.Types.ObjectId.isValid(id) ? id : null;
  const agency = kind === "agency" ? await Agency.findById(oid) : null;
  if (kind === "agency" && !agency) throw new GuildError("Agency not found.");
  const family = agency ? await familyOf(agency._id) : await Family.findOne({ _id: oid, isDisbanded: false });
  if (!agency && !family) throw new GuildError("Guild not found.");
  const before = snapshot(agency, family);
  if (name !== undefined) {
    const title = clean(name, 30);
    if (title.length < 2) throw new GuildError("Guild name must have at least 2 characters.");
    if (family) family.name = title;
    if (agency) agency.name = title;
  }
  if (image) {
    if (family) family.image = image;
    if (agency) agency.image = image;
  }
  if (family) {
    if (agencyFields.familyType === "voice" || agencyFields.familyType === "live") family.familyType = agencyFields.familyType;
    if (announcement !== undefined) family.announcement = clean(announcement, 300);
    if (maxMembers !== undefined && String(maxMembers).trim() !== "") {
      const max = parseInt(maxMembers, 10);
      if (!Number.isFinite(max) || max < Math.max(2, family.memberCount) || max > 500) throw new GuildError(`Max members must be ${Math.max(2, family.memberCount)} to 500.`);
      family.maxMembers = max;
    }
    await family.save();
  }
  if (agency) {
    applyAgencyFields(agency, agencyFields);
    await agency.save();
  }
  const changes = describeChanges(before, snapshot(agency, family));
  if (changes) await guildLog({ family: family?.toObject() || null, agency, type: "edit", operator: actor, detail: `${changes} · Guild information` });
  const row = agency || family;
  return { _id: row._id, name: row.name, familyId: family?.familyId || agency?.agencyCode };
};

/** Delete = disband: every member leaves, pending applications are closed. */
const disbandGuild = async ({ actor, id }) => {
  const family = await Family.findOne({ _id: mongoose.Types.ObjectId.isValid(id) ? id : null, isDisbanded: false }).lean();
  if (!family) throw new GuildError("Guild not found.");
  const memberIds = await FamilyMember.find({ familyId: family._id }).distinct("userId");
  await Promise.all([
    FamilyMember.deleteMany({ familyId: family._id }),
    Family.updateOne({ _id: family._id }, { $set: { isDisbanded: true, memberCount: 0 } }),
    User.updateMany({ _id: { $in: memberIds } }, { $set: { familyId: null } }),
    FamilyApplication.updateMany({ familyId: family._id, status: "pending" }, { $set: { status: "rejected" } }),
  ]);
  await guildLog({ family, users: memberIds, type: "disband", operator: actor, detail: "guild closed, member left · admin panel" });
  return { _id: family._id, members: memberIds.length };
};

/** Delete an agency: its guild page is disbanded, its hosts leave it, the agency is removed. */
const removeAgency = async ({ actor, id, from = "Guild information" }) => {
  const agency = await Agency.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!agency) throw new GuildError("Agency not found.");
  let members = 0;
  for (const f of await Family.find({ agencyId: agency._id, isDisbanded: false }).select("_id").lean()) {
    members += (await disbandGuild({ actor, id: f._id })).members;
  }
  const hosts = await Host.updateMany({ agencyId: agency._id }, { $set: { agencyId: null } });
  await Agency.deleteOne({ _id: agency._id });
  await guildLog({ agency, users: agency.ownerUserId, type: "delete", operator: actor, detail: `agency deleted · ${members} member(s) left the guild · ${hosts.modifiedCount || 0} host(s) released · ${from}` });
  return { _id: agency._id, name: agency.name, members };
};

/** Delete one row of the guild list: an agency (with its guild) or a guild made in the app. */
const removeGuild = ({ actor, id, kind }) => (kind === "agency" ? removeAgency({ actor, id }) : disbandGuild({ actor, id }));

// ───────── Guild members ─────────

/** gift coins each user received in voice rooms in the period (the anchors' income) */
const incomeOf = async (userIds, period) => {
  if (!userIds.length) return new Map();
  const rows = await History.aggregate([
    { $match: { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: userIds }, ...(period ? { createdAt: period } : {}) } },
    { $group: { _id: "$receiverUserId", coins: { $sum: "$userCoin" } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.coins]));
};

/** filters: guild (public id or name), ownerDream, memberDream, deviceId, from / to (income period and "new" counts) */
const members = async (q = {}) => {
  const { limit, skip } = paging(q);
  const period = range(q.from, q.to);
  const and = [];
  const g = clean(q.guild, 30);
  if (g) {
    const fams = await Family.find({ isDisbanded: false, $or: [{ familyId: g }, { name: { $regex: escape(g), $options: "i" } }] }).select("_id").lean();
    and.push({ familyId: { $in: fams.map((f) => f._id) } });
  }
  if (clean(q.ownerDream, 20)) {
    const owner = await findUser(q.ownerDream);
    const fams = owner ? await Family.find({ ownerId: owner._id, isDisbanded: false }).select("_id").lean() : [];
    and.push({ familyId: { $in: fams.map((f) => f._id) } });
  }
  if (clean(q.memberDream, 20)) {
    const m = await findUser(q.memberDream);
    and.push({ userId: m?._id || null });
  }
  if (clean(q.deviceId, 200)) {
    const devs = await User.find({ identity: clean(q.deviceId, 200) }).select("_id").lean();
    and.push({ userId: { $in: devs.map((d) => d._id) } });
  }
  const filter = and.length ? { $and: and } : {};
  const [rows, total, allIds] = await Promise.all([
    FamilyMember.find(filter).sort({ familyId: 1, role: 1, createdAt: 1 }).skip(skip).limit(limit).populate("userId", USER_FIELDS).populate({ path: "familyId", select: "_id familyId name ownerId", populate: { path: "ownerId", select: USER_FIELDS } }).lean(),
    FamilyMember.countDocuments(filter),
    FamilyMember.find(filter).distinct("userId"),
  ]);
  const [pageIncome, allIncome, newMembers, newGuilds] = await Promise.all([
    incomeOf(rows.map((r) => r.userId?._id).filter(Boolean), period),
    incomeOf(allIds, period),
    FamilyMember.countDocuments({ ...filter, role: { $ne: "owner" }, ...(period ? { createdAt: period } : {}) }),
    Family.countDocuments({ isDisbanded: false, ...(period ? { createdAt: period } : {}) }),
  ]);
  return {
    total,
    summary: { totalIncome: [...allIncome.values()].reduce((a, b) => a + b, 0), newMembers, newGuilds },
    rows: rows
      .filter((r) => r.userId && r.familyId)
      .map((r) => ({
        _id: r._id,
        guild: { _id: r.familyId._id, guildId: r.familyId.familyId, name: r.familyId.name, ownerDream: idOf(r.familyId.ownerId) },
        role: r.role,
        user: { _id: r.userId._id, name: r.userId.name, image: r.userId.image, dreamId: idOf(r.userId), deviceId: r.userId.identity || "" },
        income: pageIncome.get(String(r.userId._id)) || 0,
        joinedAt: r.createdAt,
      })),
  };
};

/** The agency's guild page in the app, made now (owned by ownerId) when it has none yet. */
const openGuildFor = async ({ actor, agency, ownerId }) => {
  if (await FamilyMember.exists({ userId: ownerId })) throw new GuildError("The agency owner is already in another guild.");
  const family = await Family.create({ familyId: await newGuildCode(), name: clean(agency.name, 30) || "Agency", image: agency.image || "", ownerId, agencyId: agency._id, maxMembers: 500 });
  try {
    await FamilyMember.create({ familyId: family._id, userId: ownerId, role: "owner" });
  } catch (error) {
    await Family.deleteOne({ _id: family._id });
    throw new GuildError("The agency owner is already in another guild.");
  }
  await User.updateOne({ _id: ownerId }, { $set: { familyId: family._id } });
  await guildLog({ family, users: ownerId, type: "create", operator: actor, detail: `guild page opened, as owner of agency ${agency.agencyCode || agency.name} · Guild members` });
  return family.toObject();
};

/**
 * Add a user (in no guild yet) to a guild as member or admin. The guild is picked by its row in the list
 * (kind + id: an agency or an app guild) or typed (guild id / agency code). An agency without a guild page gets
 * one now; when it has no owner either, the user added becomes its owner.
 */
const addMember = async ({ actor, guild, id, kind, dreamId, role = "member" }) => {
  const user = await findUser(dreamId);
  if (!user) throw new GuildError("No user with this Dream ID.");
  if (await FamilyMember.exists({ userId: user._id })) throw new GuildError("This user is already in a guild.");

  let agency = null;
  let family = null;
  if (kind === "agency") agency = await Agency.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  else if (kind === "guild") family = await findGuild(id);
  else {
    family = await findGuild(guild);
    if (!family && clean(guild, 20)) agency = await Agency.findOne({ agencyCode: clean(guild, 20) }).lean();
  }
  if (kind === "agency" && !agency) throw new GuildError("Agency not found.");
  if (agency) {
    if (agency.isBlock) throw new GuildError("This agency is disabled. Enable it first.");
    const other = await Agency.findOne({ _id: { $ne: agency._id }, $or: [{ memberUserIds: user._id }, { ownerUserId: user._id }] }).select("name agencyCode").lean();
    if (other) throw new GuildError(`This user is already in agency ${other.name || other.agencyCode}.`);
    family = (await familyOf(agency._id))?.toObject() || null;
    if (!family && !agency.ownerUserId) {
      //no owner yet: the user added leads the agency
      family = await openGuildFor({ actor, agency, ownerId: user._id });
      await Agency.updateOne({ _id: agency._id }, { $set: { ownerUserId: user._id }, $pull: { memberUserIds: user._id } });
      return { guildId: family.familyId, dreamId: idOf(user), role: "owner", agency: agency.name };
    }
    if (!family) family = await openGuildFor({ actor, agency, ownerId: agency.ownerUserId });
  }
  if (!family) throw new GuildError("Guild not found.");

  const r = role === "admin" ? "admin" : "member";
  //the panel may add past the guild's member limit (it grows with it, up to 500)
  const fam = await Family.findOneAndUpdate(
    { _id: family._id, isDisbanded: false, memberCount: { $lt: 500 } },
    [{ $set: { memberCount: { $add: ["$memberCount", 1] }, maxMembers: { $max: ["$maxMembers", { $add: ["$memberCount", 1] }] } } }],
    { new: true },
  ).lean();
  if (!fam) throw new GuildError("This guild is full (500 members).");
  try {
    await FamilyMember.create({ familyId: family._id, userId: user._id, role: r });
  } catch (error) {
    await Family.updateOne({ _id: family._id }, { $inc: { memberCount: -1 } });
    throw new GuildError("This user is already in a guild.");
  }
  await Promise.all([
    User.updateOne({ _id: user._id }, { $set: { familyId: family._id } }),
    FamilyApplication.updateMany({ userId: user._id, status: "pending" }, { $set: { status: "rejected" } }),
  ]);
  if (family.agencyId) await Agency.updateOne({ _id: family.agencyId }, { $addToSet: { memberUserIds: user._id } });
  await guildLog({ family, users: user._id, type: "add", operator: actor, detail: `added as ${r === "admin" ? "guild admin" : "guild member"}${agency ? ` to agency ${agency.agencyCode || agency.name}` : ""} · Guild members` });
  return { guildId: family.familyId, dreamId: idOf(user), role: r, agency: agency?.name || family.name };
};

/** Revise a member's role: member / admin, or owner (the old owner becomes admin). */
const setRole = async ({ actor, id, role }) => {
  if (!["member", "admin", "owner"].includes(role)) throw new GuildError("Choose member, admin or owner.");
  const m = await FamilyMember.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!m) throw new GuildError("Member not found.");
  const family = await Family.findOne({ _id: m.familyId, isDisbanded: false }).lean();
  if (!family) throw new GuildError("Guild not found.");
  if (m.role === role) return { role };
  if (m.role === "owner") throw new GuildError("Choose another member as owner; the current owner then becomes admin.");
  if (role === "owner") {
    await FamilyMember.updateOne({ familyId: family._id, role: "owner" }, { $set: { role: "admin" } });
    await FamilyMember.updateOne({ _id: m._id }, { $set: { role: "owner" } });
    await Family.updateOne({ _id: family._id }, { $set: { ownerId: m.userId } });
    //its agency follows: the new owner leads it, the old one stays a member
    if (family.agencyId) {
      await Agency.updateOne({ _id: family.agencyId }, { $set: { ownerUserId: m.userId }, $pull: { memberUserIds: m.userId } });
      await Agency.updateOne({ _id: family.agencyId }, { $addToSet: { memberUserIds: family.ownerId } });
    }
    await guildLog({ family, users: m.userId, type: "transfer", operator: actor, detail: "made guild owner (old owner → admin) · Guild members" });
  } else {
    await FamilyMember.updateOne({ _id: m._id }, { $set: { role } });
    await guildLog({ family, users: m.userId, type: "role", operator: actor, detail: `${m.role} → ${role} · Guild members` });
  }
  return { role };
};

const removeMember = async ({ actor, id }) => {
  const m = await FamilyMember.findById(mongoose.Types.ObjectId.isValid(id) ? id : null).lean();
  if (!m) throw new GuildError("Member not found.");
  if (m.role === "owner") throw new GuildError("The owner cannot be removed. Make another member owner, or delete the guild.");
  const family = await Family.findById(m.familyId).lean();
  const removed = await FamilyMember.deleteOne({ _id: m._id });
  if (removed.deletedCount === 1) {
    await Promise.all([Family.updateOne({ _id: m.familyId }, { $inc: { memberCount: -1 } }), User.updateOne({ _id: m.userId }, { $set: { familyId: null } })]);
    if (family?.agencyId) await Agency.updateOne({ _id: family.agencyId }, { $pull: { memberUserIds: m.userId } });
    if (family) await guildLog({ family, users: m.userId, type: "remove", operator: actor, detail: `removed (was ${m.role}) · Guild members` });
  }
  return { removed: removed.deletedCount === 1 };
};

// ───────── Anchor operation record ─────────

const operations = async (q = {}) => {
  const { limit, skip } = paging(q);
  const filter = {};
  if (clean(q.anchorDream, 20)) {
    const u = await findUser(q.anchorDream);
    filter.$or = [{ userUniqueId: clean(q.anchorDream, 20) }, ...(u ? [{ userId: u._id }] : [])];
  }
  if (GuildLog.GUILD_LOG_TYPES.includes(q.type)) filter.type = q.type;
  const g = clean(q.guild, 30);
  if (g) filter.$and = [{ $or: [{ guildCode: g }, { agencyCode: g.toUpperCase() }, { guildName: { $regex: escape(g), $options: "i" } }] }];
  if (["user", "admin", "subadmin", "system"].includes(q.operatorType)) filter.operatorType = q.operatorType;
  const period = range(q.from, q.to);
  if (period) filter.createdAt = period;
  const [rows, total] = await Promise.all([GuildLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), GuildLog.countDocuments(filter)]);
  return { total, types: GuildLog.GUILD_LOG_TYPES, rows };
};

// ───────── Guild anchor daily reward record ─────────

/**
 * Per member and day (India time): the gift coins they received in voice rooms. Gift income is paid to the
 * receiver when the gift is sent, so every row is already credited; this page only reports it.
 */
const dailyRewards = async (q = {}) => {
  const { limit, skip } = paging(q);
  const memberRows = await FamilyMember.find({}).select("userId familyId").lean();
  let memberIds = memberRows.map((m) => m.userId);
  if (clean(q.dreamId, 20)) {
    const u = await findUser(q.dreamId);
    memberIds = u ? memberIds.filter((id) => String(id) === String(u._id)) : [];
  }
  const period = range(q.from, q.to);
  const match = { type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: { $in: memberIds }, ...(period ? { createdAt: period } : {}) };
  const day = { $dateToString: { format: "%Y%m%d", date: "$createdAt", timezone: "+05:30" } };
  const [out] = await History.aggregate([
    { $match: match },
    { $group: { _id: { day, user: "$receiverUserId" }, coins: { $sum: "$userCoin" }, gifts: { $sum: 1 }, last: { $max: "$createdAt" } } },
    {
      $facet: {
        rows: [{ $sort: { "_id.day": -1, coins: -1 } }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: "n" }],
        sum: [{ $group: { _id: null, coins: { $sum: "$coins" }, people: { $addToSet: "$_id.user" } } }],
      },
    },
  ]);
  const rows = out?.rows || [];
  const users = await User.find({ _id: { $in: rows.map((r) => r._id.user) } }).select(USER_FIELDS).lean();
  const byUser = new Map(users.map((u) => [String(u._id), u]));
  const familyOf = new Map(memberRows.map((m) => [String(m.userId), m.familyId]));
  const fams = await Family.find({ _id: { $in: [...new Set(rows.map((r) => String(familyOf.get(String(r._id.user)))))].filter(mongoose.Types.ObjectId.isValid) } }).select("_id familyId name").lean();
  const famById = new Map(fams.map((f) => [String(f._id), f]));
  return {
    total: out?.total?.[0]?.n || 0,
    summary: { totalIncome: out?.sum?.[0]?.coins || 0, people: out?.sum?.[0]?.people?.length || 0 },
    rows: rows.map((r) => {
      const u = byUser.get(String(r._id.user));
      const f = famById.get(String(familyOf.get(String(r._id.user))));
      return { day: r._id.day, userId: r._id.user, dreamId: idOf(u), name: u?.name || "", guildId: f?.familyId || "", guildName: f?.name || "", coins: r.coins, gifts: r.gifts, status: "credited", createdAt: r.last };
    }),
  };
};

/** Details of one row: the gifts of that day. */
const dailyRewardDetail = async ({ userId, day }) => {
  if (!mongoose.Types.ObjectId.isValid(userId) || !/^\d{8}$/.test(String(day))) throw new GuildError("Invalid record.");
  const d = String(day);
  const from = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) - IST);
  const rows = await History.find({ type: HISTORY_TYPE.GIFT_IN_VOICE_ROOM, receiverUserId: userId, createdAt: { $gte: from, $lt: new Date(from.getTime() + 24 * 3600 * 1000) } })
    .sort({ createdAt: -1 })
    .limit(500)
    .populate("userId", USER_FIELDS)
    .lean();
  return rows.map((h) => ({ _id: h._id, sender: h.userId ? { name: h.userId.name, dreamId: idOf(h.userId) } : null, giftImage: h.giftImage, giftCount: h.giftCount, coins: h.userCoin, createdAt: h.createdAt }));
};

module.exports = { GuildError, levelOf, guilds, createGuild, reviseGuild, disbandGuild, removeAgency, removeGuild, setBlock, agencySnapshot, recordAgencyEdit, members, addMember, setRole, removeMember, operations, dailyRewards, dailyRewardDetail };
