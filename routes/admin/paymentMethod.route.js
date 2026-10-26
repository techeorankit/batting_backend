//express
const express = require("express");
const route = express.Router();

//multer
const multer = require("multer");
const storage = require("../../util/multer");
const upload = multer({ storage });

//checkAccessWithSecretKey
const checkAccessWithSecretKey = require("../../checkAccess");
const { checkPermission, MODULES } = require("../../middleware/checkPermission.middleware");

//controller
const PaymentMethodController = require("../../controllers/admin/paymentMethod.controller");

//Create Payment Method
route.post("/addPaymentMethod", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), upload.single("image"), PaymentMethodController.addPaymentMethod);

//Update Payment Method
route.patch("/modifyPaymentMethod", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), upload.single("image"), PaymentMethodController.modifyPaymentMethod);

//handle the isActive status of the payment method
route.patch("/updatePaymentMethodStatus", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING),  PaymentMethodController.updatePaymentMethodStatus);

//Get All Payment Methods
route.get("/retrievePaymentMethods", checkAccessWithSecretKey(), PaymentMethodController.retrievePaymentMethods);

//Disable Payment Method
route.delete("/discardPaymentMethod", checkAccessWithSecretKey(), checkPermission(MODULES.SETTING), PaymentMethodController.discardPaymentMethod);

module.exports = route;
