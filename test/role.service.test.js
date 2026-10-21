//Display role grants: permissions, priority ordering, expiry and audit trail.
//  TEST_MONGO_URL=mongodb://127.0.0.1:27017/dreamlive_role_test npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.io = { in: () => ({ emit() {} }), to: () => ({ emit() {} }) };
global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_ROLES || "mongodb://127.0.0.1:27017/dreamlive_role_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const User = require("../models/user.model");
const UserRole = require("../models/userRole.model");
const AuditLog = require("../models/auditLog.model");
const svc = require("../util/role.service");

const mainAdmin = { type: "admin", id: new mongoose.Types.ObjectId(), email: "owner@example.com" };
const subAdmin = { type: "subadmin", id: new mongoose.Types.ObjectId(), email: "staff@example.com" };
let user;

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  user = await User.create({ name: "Rocky", uniqueId: "1041113", firebaseUid: "rocky-uid" });
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("sub-admins cannot grant restricted roles", async () => {
  await assert.rejects(svc.grantRole({ actor: subAdmin, user, role: "super_admin" }), /Only the main admin/);
  assert.equal(await UserRole.countDocuments(), 0);
});

test("unknown roles and bad durations are refused", async () => {
  await assert.rejects(svc.grantRole({ actor: mainAdmin, user, role: "emperor" }), /Unknown role/);
  await assert.rejects(svc.grantRole({ actor: mainAdmin, user, role: "bd", days: -3 }), /days must be/);
});

test("grants are stored, audited and ordered by priority", async () => {
  await svc.grantRole({ actor: subAdmin, user, role: "coin_seller", days: 30 });
  const { displayRoles } = await svc.grantRole({ actor: mainAdmin, user, role: "admin" });
  assert.deepEqual(displayRoles, ["admin", "coin_seller"]);
  assert.deepEqual((await User.findById(user._id).lean()).displayRoles, ["admin", "coin_seller"]);
  assert.equal(await AuditLog.countDocuments({ action: "role.grant", targetId: user._id }), 2);
});

test("granting an active role again extends it instead of duplicating", async () => {
  await svc.grantRole({ actor: subAdmin, user, role: "coin_seller", days: 90 });
  assert.equal(await UserRole.countDocuments({ userId: user._id, role: "coin_seller", revokedAt: null }), 1);
  assert.equal(await AuditLog.countDocuments({ action: "role.extend" }), 1);
});

test("expired grants disappear from the user's badges", async () => {
  await svc.grantRole({ actor: subAdmin, user, role: "bd", days: 1 });
  await UserRole.updateOne({ userId: user._id, role: "bd" }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const touched = await svc.expireRoles();
  assert.ok(touched >= 1);
  assert.deepEqual((await User.findById(user._id).lean()).displayRoles, ["admin", "coin_seller"]);
});

test("revoking: sub-admins cannot remove restricted roles, the main admin can", async () => {
  const adminGrant = await UserRole.findOne({ userId: user._id, role: "admin" });
  await assert.rejects(svc.revokeRole({ actor: subAdmin, grantId: adminGrant._id }), /Only the main admin/);

  const { displayRoles } = await svc.revokeRole({ actor: mainAdmin, grantId: adminGrant._id });
  assert.deepEqual(displayRoles, ["coin_seller"]);
  await assert.rejects(svc.revokeRole({ actor: mainAdmin, grantId: adminGrant._id }), /already revoked/);
  assert.equal(await AuditLog.countDocuments({ action: "role.revoke" }), 1);
});
