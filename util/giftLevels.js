const Host = require("../models/host.model");
const User = require("../models/user.model");

/**
 * Receive (charm) level for gifts paid to a host (chat, call and live gifts): the host's user
 * account gains the gift's coin value. The sender's Send (wealth) level is raised together with
 * the coin debit. Never throws: a paid gift must not fail on a level update.
 */
const addHostCharm = async (hostId, coins) => {
  try {
    const value = Math.round(Number(coins) || 0);
    if (!hostId || value <= 0) return;
    const host = await Host.findById(hostId).select("userId").lean();
    if (host?.userId) await User.updateOne({ _id: host.userId }, { $inc: { charm: value } });
  } catch (error) {
    console.error("addHostCharm", error?.message);
  }
};

module.exports = { addHostCharm };
