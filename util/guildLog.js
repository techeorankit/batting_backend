//Writes the Anchor operation record. Never breaks the action it records: a failed log is only reported.
const GuildLog = require("../models/guildLog.model");
const User = require("../models/user.model");

/** operator: a user id (app action) or { type: "admin" | "subadmin" | "system", id, email } */
const operatorOf = async (operator) => {
  if (!operator) return { operatorType: "system" };
  if (operator.type) return { operatorType: operator.type, operatorId: operator.id || null, operatorName: operator.email || operator.type };
  const u = await User.findById(operator).select("_id name uniqueId").lean();
  return { operatorType: "user", operatorId: u?._id || null, operatorName: u ? `${u.name || ""} (${u.uniqueId})` : "" };
};

/** family: Family doc (or { _id, familyId, name }); users: one id or many */
const guildLog = async ({ family, users, type, operator, detail = "" }) => {
  try {
    const ids = (Array.isArray(users) ? users : [users]).filter(Boolean);
    const [op, people] = await Promise.all([operatorOf(operator), User.find({ _id: { $in: ids } }).select("_id name uniqueId").lean()]);
    const byId = new Map(people.map((p) => [String(p._id), p]));
    const base = { familyId: family._id, guildCode: family.familyId || "", guildName: family.name || "", type, detail, ...op };
    const rows = ids.length ? ids.map((id) => ({ ...base, userId: id, userUniqueId: byId.get(String(id))?.uniqueId || "", userName: byId.get(String(id))?.name || "" })) : [base];
    await GuildLog.insertMany(rows);
  } catch (error) {
    console.error("guild log failed:", error?.message);
  }
};

module.exports = { guildLog };
