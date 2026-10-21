const mongoose = require("mongoose");

const UserRole = require("../../models/userRole.model");
const AuditLog = require("../../models/auditLog.model");
const { roleCatalogue } = require("../../types/roles");
const roleSvc = require("../../util/role.service");

exports.fetchRoleCatalogue = async (req, res) => {
  return res.status(200).json({ status: true, message: "Role catalogue.", data: roleCatalogue(), canGrantRestricted: Boolean(req.admin) });
};

//grants, newest first; filter by user (id or uniqueId), role, active only
exports.retrieveRoleGrants = async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const filter = {};

    if (req.query.userId || req.query.uniqueId) {
      const user = await roleSvc.findUser({ userId: req.query.userId, uniqueId: req.query.uniqueId });
      if (!user) return res.status(200).json({ status: true, message: "No user.", total: 0, data: [] });
      filter.userId = user._id;
    }
    if (req.query.role) filter.role = String(req.query.role);
    if (req.query.activeOnly === "true") Object.assign(filter, roleSvc.activeFilter());

    const [data, total] = await Promise.all([
      UserRole.find(filter).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).populate("userId", "name uniqueId image").lean(),
      UserRole.countDocuments(filter),
    ]);

    const now = Date.now();
    return res.status(200).json({
      status: true,
      message: "Role grants fetched.",
      total,
      data: data.map(({ userId, ...g }) => ({ ...g, user: userId, isActive: !g.revokedAt && (!g.expiresAt || new Date(g.expiresAt).getTime() > now) })),
    });
  } catch (error) {
    console.error("retrieveRoleGrants", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.grantUserRole = async (req, res) => {
  try {
    const { userId, uniqueId, role, days, note } = req.body || {};
    const user = await roleSvc.findUser({ userId, uniqueId });
    if (!user) return res.status(200).json({ status: false, message: "User not found." });

    const result = await roleSvc.grantRole({ actor: roleSvc.actorOf(req), user, role, days, note, ip: req.ip });
    return res.status(200).json({ status: true, message: `Role granted to ${user.name || user.uniqueId}.`, data: result });
  } catch (error) {
    if (error instanceof roleSvc.RoleError) return res.status(200).json({ status: false, message: error.message });
    console.error("grantUserRole", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.revokeUserRole = async (req, res) => {
  try {
    const result = await roleSvc.revokeRole({ actor: roleSvc.actorOf(req), grantId: req.query.grantId, ip: req.ip });
    return res.status(200).json({ status: true, message: "Role revoked.", data: result });
  } catch (error) {
    if (error instanceof roleSvc.RoleError) return res.status(200).json({ status: false, message: error.message });
    console.error("revokeUserRole", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

exports.retrieveAuditLogs = async (req, res) => {
  try {
    const start = Math.max(1, parseInt(req.query.start) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 30));
    const filter = {};
    if (req.query.action) filter.action = String(req.query.action);
    if (req.query.targetId && mongoose.Types.ObjectId.isValid(req.query.targetId)) filter.targetId = req.query.targetId;

    const [data, total] = await Promise.all([AuditLog.find(filter).sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit).lean(), AuditLog.countDocuments(filter)]);
    return res.status(200).json({ status: true, message: "Audit logs fetched.", total, data });
  } catch (error) {
    console.error("retrieveAuditLogs", error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
