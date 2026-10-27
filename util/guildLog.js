//Writes the Anchor operation record. Never breaks the action it records: a failed log is only reported.
const GuildLog = require("../models/guildLog.model");
const User = require("../models/user.model");
const Agency = require("../models/agency.model");

/** operator: a user id (app action) or { type: "admin" | "subadmin" | "system", id, email } */
const operatorOf = async (operator) => {
  if (!operator) return { operatorType: "system" };
  if (operator.type) return { operatorType: operator.type, operatorId: operator.id || null, operatorName: operator.email || operator.type };
  const u = await User.findById(operator).select("_id name uniqueId").lean();
  return { operatorType: "user", operatorId: u?._id || null, operatorName: u ? `${u.name || ""} (${u.uniqueId})` : "" };
};

/**
 * family: Family doc (or { _id, familyId, name, agencyId }); agency: Agency doc when known (or instead of a family);
 * users: one id or many (none for guild-level rows such as edit / enable / disable)
 */
const guildLog = async ({ family = null, agency = null, users, type, operator, detail = "" }) => {
  try {
    const ids = (Array.isArray(users) ? users : [users]).filter(Boolean);
    let ag = agency;
    if (!ag && family?.agencyId) ag = await Agency.findById(family.agencyId).select("_id agencyCode name").lean();
    const [op, people] = await Promise.all([operatorOf(operator), User.find({ _id: { $in: ids } }).select("_id name uniqueId specialId").lean()]);
    const byId = new Map(people.map((p) => [String(p._id), p]));
    const base = {
      familyId: family?._id || null,
      agencyId: ag?._id || family?.agencyId || null,
      agencyCode: ag?.agencyCode || "",
      guildCode: family?.familyId || "",
      guildName: family?.name || ag?.name || "",
      type,
      detail: String(detail || "").slice(0, 500),
      ...op,
    };
    const rows = ids.length ? ids.map((id) => ({ ...base, userId: id, userUniqueId: byId.get(String(id))?.specialId || byId.get(String(id))?.uniqueId || "", userName: byId.get(String(id))?.name || "" })) : [base];
    await GuildLog.insertMany(rows);
  } catch (error) {
    console.error("guild log failed:", error?.message);
  }
};

module.exports = { guildLog };
