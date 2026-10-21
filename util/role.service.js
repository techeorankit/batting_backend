const mongoose = require("mongoose");

const User = require("../models/user.model");
const UserRole = require("../models/userRole.model");
const AuditLog = require("../models/auditLog.model");
const { DISPLAY_ROLES, sortRoles } = require("../types/roles");

class RoleError extends Error {}

const activeFilter = (now = new Date()) => ({ revokedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] });

//recomputes the denormalised User.displayRoles (highest priority first)
const syncUserRoles = async (userId) => {
  const grants = await UserRole.find({ userId, ...activeFilter() }).select("role").lean();
  const displayRoles = sortRoles(grants.map((g) => g.role));
  await User.updateOne({ _id: userId }, { $set: { displayRoles } });
  return displayRoles;
};

const actorOf = (req) => {
  if (req.admin) return { type: "admin", id: req.admin._id, email: req.admin.email || "" };
  if (req.subadmin) return { type: "subadmin", id: req.subadmin._id, email: req.subadmin.email || "" };
  return { type: "system", id: null, email: "" };
};

const audit = (actor, action, targetType, targetId, details, ip) =>
  AuditLog.create({ actorType: actor.type, actorId: actor.id, actorEmail: actor.email, action, targetType, targetId, details, ip: ip || "" });

const findUser = async ({ userId, uniqueId }) => {
  if (userId && mongoose.Types.ObjectId.isValid(userId)) return User.findById(userId).select("_id name uniqueId image").lean();
  if (uniqueId) return User.findOne({ uniqueId: String(uniqueId).trim() }).select("_id name uniqueId image").lean();
  return null;
};

//grant: restricted roles need the main admin; an existing active grant of the same role is extended instead of duplicated
const grantRole = async ({ actor, user, role, days, note, ip }) => {
  const def = DISPLAY_ROLES[role];
  if (!def) throw new RoleError("Unknown role.");
  if (def.restricted && actor.type !== "admin") throw new RoleError(`Only the main admin can grant "${def.label}".`);

  const d = days === undefined || days === null || days === "" ? null : Number(days);
  if (d !== null && (!Number.isFinite(d) || d <= 0 || d > 3650)) throw new RoleError("days must be between 1 and 3650, or empty for permanent.");
  const expiresAt = d === null ? null : new Date(Date.now() + d * 24 * 3600 * 1000);

  const existing = await UserRole.findOne({ userId: user._id, role, ...activeFilter() });
  let grant;
  if (existing) {
    existing.expiresAt = expiresAt;
    existing.note = String(note || existing.note || "").slice(0, 200);
    grant = await existing.save();
  } else {
    grant = await UserRole.create({ userId: user._id, role, expiresAt, note: String(note || "").slice(0, 200), grantedByType: actor.type, grantedById: actor.id });
  }

  const displayRoles = await syncUserRoles(user._id);
  await audit(actor, existing ? "role.extend" : "role.grant", "User", user._id, { role, expiresAt, note: grant.note, userUniqueId: user.uniqueId }, ip);
  return { grant, displayRoles };
};

const revokeRole = async ({ actor, grantId, ip }) => {
  if (!mongoose.Types.ObjectId.isValid(grantId)) throw new RoleError("Invalid grant id.");
  const grant = await UserRole.findById(grantId);
  if (!grant || grant.revokedAt) throw new RoleError("Grant not found or already revoked.");
  if (DISPLAY_ROLES[grant.role]?.restricted && actor.type !== "admin") throw new RoleError(`Only the main admin can revoke "${DISPLAY_ROLES[grant.role].label}".`);

  grant.revokedAt = new Date();
  grant.revokedById = actor.id;
  await grant.save();

  const displayRoles = await syncUserRoles(grant.userId);
  await audit(actor, "role.revoke", "User", grant.userId, { role: grant.role, grantId: grant._id }, ip);
  return { displayRoles };
};

//periodic cleanup: users whose grants expired get their badges removed
const expireRoles = async () => {
  const now = new Date();
  const expiredUserIds = await UserRole.distinct("userId", { revokedAt: null, expiresAt: { $ne: null, $lte: now } });
  for (const userId of expiredUserIds) await syncUserRoles(userId);
  return expiredUserIds.length;
};

module.exports = { RoleError, activeFilter, syncUserRoles, actorOf, audit, findUser, grantRole, revokeRole, expireRoles };
