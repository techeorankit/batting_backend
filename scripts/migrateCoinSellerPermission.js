/**
 * Coin resellers used to be guarded by the "User Role" permission; they now have their own "Coin Seller" module.
 * Gives every role that has "User Role" the same actions on "Coin Seller", so no staff member loses access.
 * Safe to run more than once.
 *
 *   node scripts/migrateCoinSellerPermission.js
 */
const { validateEnv } = require("../config/env");
validateEnv();

const mongoose = require("mongoose");
const Role = require("../models/role.model");

(async () => {
  try {
    await mongoose.connect(process.env.MongoDb_Connection_String, { serverSelectionTimeoutMS: 10000 });
    let updated = 0;
    for (const role of await Role.find({ "permissions.module": "User Role" })) {
      if (role.permissions.some((p) => p.module === "Coin Seller")) continue;
      const userRole = role.permissions.find((p) => p.module === "User Role");
      role.permissions.push({ module: "Coin Seller", actions: [...userRole.actions] });
      await role.save();
      updated++;
    }
    console.log(`Coin Seller permission added to ${updated} role(s).`);
    process.exit(0);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
})();
