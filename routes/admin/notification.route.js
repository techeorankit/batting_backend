//express
const express = require("express");
const route = express.Router();

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const NotificationController = require("../../controllers/admin/notification.controller");

//multer
const multer = require("multer");
const storage = require("../../util/multer");
const upload = multer({ storage });

//sending a notification from admin to a specific user
route.post("/sendNotificationToSingleUserByAdmin", checkAccessWithSecretKey(), checkPermission(MODULES.USER), upload.single("image"), NotificationController.sendNotificationToSingleUserByAdmin);

//sending a notification from admin to a specific host
route.post("/sendNotificationToSingleHostByAdmin", checkAccessWithSecretKey(), checkPermission(MODULES.HOST), upload.single("image"), NotificationController.sendNotificationToSingleHostByAdmin);

//sending a notification from admin to user/host/both
route.post("/sendNotifications", checkAccessWithSecretKey(), checkPermission(MODULES.USER), upload.single("image"), NotificationController.sendNotifications);

module.exports = route;
