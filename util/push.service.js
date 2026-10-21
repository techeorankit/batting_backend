const User = require("../models/user.model");

//tokens that can never receive a push (the app sends this placeholder when FCM registration failed)
const INVALID_TOKENS = new Set(["", "fcm_token_unavailable"]);

/**
 * Sends a data-only push like the rest of the backend (the app shows it with awesome_notifications and
 * routes by `type`). Never throws: a failed push must not fail the action that triggered it.
 */
const notifyUser = async (userId, { title, body, type, extra = {} }) => {
  try {
    if (!userId) return false;
    const user = await User.findById(userId).select("fcmToken isBlock").lean();
    if (!user || user.isBlock || INVALID_TOKENS.has(user.fcmToken || "")) return false;

    const data = { title: String(title), body: String(body), type: String(type) };
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) data[k] = String(v);

    //loaded lazily so tests and scripts without Firebase credentials can import this module
    const admin = await require("./privateKey");
    await admin.messaging().send({ token: user.fcmToken, data, android: { priority: "high" } });
    return true;
  } catch (error) {
    console.error("push failed:", error?.message);
    return false;
  }
};

//fire-and-forget helper for request handlers
const notify = (userId, message) => {
  notifyUser(userId, message).catch(() => {});
};

module.exports = { notifyUser, notify };
