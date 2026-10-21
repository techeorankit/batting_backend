//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");

//controller
const UserRoleController = require("../../controllers/admin/userRole.controller");

const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//display roles that can be granted (badges / frames / medals)
route.get("/fetchRoleCatalogue", checkPermission(MODULES.USER_ROLE), checkAccessWithSecretKey(), UserRoleController.fetchRoleCatalogue);

//grants list (filter by user, role, active)
route.get("/retrieveRoleGrants", checkPermission(MODULES.USER_ROLE), checkAccessWithSecretKey(), UserRoleController.retrieveRoleGrants);

//grant a display role (restricted roles: main admin only)
route.post("/grantUserRole", checkPermission(MODULES.USER_ROLE), checkAccessWithSecretKey(), UserRoleController.grantUserRole);

//revoke a grant
route.patch("/revokeUserRole", checkPermission(MODULES.USER_ROLE), checkAccessWithSecretKey(), UserRoleController.revokeUserRole);

//audit trail of sensitive actions
route.get("/retrieveAuditLogs", checkPermission(MODULES.USER_ROLE), checkAccessWithSecretKey(), UserRoleController.retrieveAuditLogs);

module.exports = route;
