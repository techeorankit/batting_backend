//Account login: a user signs in with their Dream ID (or special ID) and a password they set in the app.
//The password is stored as a salted scrypt hash; repeated wrong passwords lock the account for a while.
const crypto = require("crypto");

const User = require("../models/user.model");

class PasswordError extends Error {}

const MIN_LENGTH = 6;
const MAX_LENGTH = 64;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

const hash = (password) => {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(String(password), salt, 64).toString("hex")}`;
};

const matches = (password, stored) => {
  const [salt, digest] = String(stored || "").split(":");
  if (!salt || !digest) return false;
  const candidate = crypto.scryptSync(String(password || ""), salt, 64);
  const expected = Buffer.from(digest, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
};

const checkStrength = (password) => {
  const p = String(password || "");
  if (p.length < MIN_LENGTH) throw new PasswordError(`The password needs at least ${MIN_LENGTH} characters.`);
  if (p.length > MAX_LENGTH) throw new PasswordError(`The password can have at most ${MAX_LENGTH} characters.`);
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) throw new PasswordError("Use letters and numbers in the password.");
};

//wrong-password counters per account (kept in memory; a restart clears them)
const fails = new Map();

/** Verifies Dream ID + password; returns the user's Firebase UID for a custom token. */
const verifyLogin = async ({ account, password }) => {
  const id = String(account || "").trim();
  if (!id || !password) throw new PasswordError("Enter your ID and password.");
  const key = id.toLowerCase();
  const f = fails.get(key);
  if (f && f.until > Date.now()) throw new PasswordError(`Too many wrong passwords. Try again in ${Math.ceil((f.until - Date.now()) / 60000)} minutes.`);

  const user = await User.findOne({ $or: [{ uniqueId: id }, { specialId: id }] }).select("+passwordHash firebaseUid isBlock").lean();
  const ok = user && user.passwordHash && matches(password, user.passwordHash);
  if (!ok) {
    //a finished lock starts a new count; otherwise mistakes add up
    const expired = f && f.until > 0 && f.until <= Date.now();
    const count = (expired ? 0 : f?.count || 0) + 1;
    fails.set(key, { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
    //the same answer whether the ID or the password is wrong
    if (user && !user.passwordHash) throw new PasswordError("This account has no password yet. Log in with Google or Facebook and set one in Profile → Account & Password.");
    throw new PasswordError("Wrong ID or password.");
  }
  fails.delete(key);
  if (user.isBlock) throw new PasswordError("🚷 User is blocked by the admin.");
  if (!user.firebaseUid) throw new PasswordError("This account cannot use password login. Please log in with Google or Facebook.");
  return { firebaseUid: user.firebaseUid };
};

/** Sets or changes the password of the signed-in user (the current one is needed to change it). */
const setPassword = async ({ userId, currentPassword, newPassword }) => {
  const user = await User.findById(userId).select("+passwordHash").lean();
  if (!user) throw new PasswordError("User not found.");
  if (user.passwordHash && !matches(currentPassword, user.passwordHash)) throw new PasswordError("The current password is wrong.");
  checkStrength(newPassword);
  await User.updateOne({ _id: userId }, { $set: { passwordHash: hash(newPassword), passwordSetAt: new Date() } });
  return { hasPassword: true };
};

const status = async (userId) => {
  const user = await User.findById(userId).select("+passwordHash uniqueId specialId passwordSetAt loginType").lean();
  if (!user) throw new PasswordError("User not found.");
  return { hasPassword: Boolean(user.passwordHash), accountId: user.specialId || user.uniqueId, passwordSetAt: user.passwordSetAt || null, loginType: user.loginType };
};

module.exports = { PasswordError, hash, matches, verifyLogin, setPassword, status, MIN_LENGTH };
