const admin = require("firebase-admin");

const privateKey = settingJSON?.privateKey;

if (!privateKey) {
  process.exit(1); // Exit process to prevent running without credentials
}

//import model
const User = require("../models/user.model");
const { isIpBanned } = require("../util/ban.service");

const validateUserAccessToken = async (req, res, next) => {
  const authHeader = req.headers["authorization"] || req.headers["Authorization"];
  const userUid = req.headers["x-user-uid"];

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ status: false, message: "Authorization token required" });
  }

  if (!userUid) {
    return res.status(401).json({ status: false, message: "User UID required for authentication." });
  }

  if (isIpBanned(req.ip)) {
    return res.status(403).json({ status: false, message: "🚷 This network is banned by the admin." });
  }

  const token = authHeader.split("Bearer ")[1];

  try {
    const [decodedToken, mongoUser] = await Promise.all([admin.auth().verifyIdToken(token), User.findOne({ firebaseUid: userUid }).select("_id isBlock").lean()]);

    if (!decodedToken) {
      return res.status(401).json({ status: false, message: "Invalid token. Authorization failed." });
    }

    //the uid header must belong to the token holder, otherwise any signed-in user could act as another user
    if (decodedToken.uid !== userUid) {
      return res.status(401).json({ status: false, message: "Token does not match the user. Authorization failed." });
    }

    if (!mongoUser) {
      return res.status(200).json({ status: false, message: "User not found in the database." });
    }

    if (mongoUser.isBlock) {
      return res.status(403).json({ status: false, message: "🚷 User are blocked by the admin." });
    }

    req.user = {
      uid: decodedToken.uid,
      userId: mongoUser._id,
    };

    next();
  } catch (error) {
    return res.status(401).json({
      status: false,
      message: error.code === "auth/id-token-expired" ? "Token expired. Please reauthenticate." : "Invalid token. Authorization failed.",
    });
  }
};

module.exports = validateUserAccessToken;
