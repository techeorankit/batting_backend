const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};
const url = process.env.TEST_MONGO_URL_GOOGLE || "mongodb://127.0.0.1:27017/dreamlive_google_onboarding_test";
if (!/test/i.test(url)) throw new Error("Refusing a non-test database");
const firebasePath = require.resolve("../util/privateKey");
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: Promise.resolve({ messaging: () => ({ send: async () => "ok" }) }) };
const User = require("../models/user.model");
const History = require("../models/history.model");
const controller = require("../controllers/client/user.controller");
const response = () => ({ code: 0, body: null, status(n) { this.code = n; return this; }, json(data) { this.body = data; return this; } });

test.before(async () => { await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 }); await mongoose.connection.dropDatabase(); await Promise.all([User.init(), History.init()]); });
test.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });

test("new Google login requires profile until saved; existing accounts remain complete", async () => {
  const req = { user: { uid: "google-new-test", provider: "google.com" }, ip: "127.0.0.1", body: { loginType: 2, identity: "google-device", fcmToken: "test", email: "new@example.com", name: "Google name", image: "", dob: "12/06/2025" } };
  let res = response(); await controller.signInOrSignUpUser(req, res);
  assert.equal(res.body.signUp, true); assert.equal(res.body.profileComplete, false);
  const id = res.body.user._id;
  res = response(); await controller.signInOrSignUpUser(req, res);
  assert.equal(res.body.signUp, false); assert.equal(res.body.profileComplete, false);
  res = response(); await controller.completeGoogleProfile({ user: { userId: id } }, res);
  assert.equal(res.body.status, false);
  res = response(); await controller.modifyUserProfile({ user: { userId: id }, body: { name: "Chosen name", gender: "female", country: "India", dob: "01/01/1996" } }, res);
  assert.equal(res.body.status, true);
  res = response(); await controller.modifyUserProfile({ user: { userId: id }, body: { bio: 'hello' } }, res);
  assert.equal((await User.findById(id).lean()).bio, 'hello');
  res = response(); await controller.modifyUserProfile({ user: { userId: id }, body: { bio: '' } }, res);
  assert.equal((await User.findById(id).lean()).bio, '');
  const saved = await User.findById(id).lean();
  assert.deepEqual([saved.name, saved.gender, saved.country, saved.dob], ["Chosen name", "female", "india", "01/01/1996"]);
  res = response(); await controller.completeGoogleProfile({ user: { userId: id } }, res);
  assert.equal(res.body.status, true);
  res = response(); await controller.signInOrSignUpUser(req, res);
  assert.equal(res.body.profileComplete, true); assert.equal(res.body.user.name, "Chosen name");
  assert.equal((await User.findById(id).lean()).dob, "01/01/1996");
  const legacy = await User.create({ firebaseUid: "google-old-test", loginType: 2, email: "old@example.com", name: "Existing", uniqueId: "98765431" });
  assert.equal(legacy.profileComplete, true);
});
