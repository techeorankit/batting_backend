const User = require("../models/user.model");
const Host = require("../models/host.model");
const StoreItem = require("../models/storeItem.model");

const ID_LENGTH = 7;

/** a random 7-digit ID (1000000–9999999, never starting with 0) */
const randomId = () => String(Math.floor(10 ** (ID_LENGTH - 1) + Math.random() * 9 * 10 ** (ID_LENGTH - 1)));

/**
 * New Dream ID for a user or host: 7 digits, not used by any account (normal or special ID) and not a special ID on sale.
 */
const generateUniqueId = async () => {
  for (;;) {
    const uniqueId = randomId();
    const [user, host, special] = await Promise.all([
      User.exists({ $or: [{ uniqueId }, { specialId: uniqueId }] }),
      Host.exists({ uniqueId }),
      StoreItem.exists({ category: "special_id", name: uniqueId }),
    ]);
    if (!user && !host && !special) return uniqueId;
  }
};

module.exports = generateUniqueId;
module.exports.ID_LENGTH = ID_LENGTH;
