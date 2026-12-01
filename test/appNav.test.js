//App navigation: defaults match the app, admin add / edit / hide / disable / delete / reorder / look, the app gets visible items only.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_APPNAV || "mongodb://127.0.0.1:27017/dreamlive_appnav_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const { AppNavItem, AppNavStyle } = require("../models/appNav.model");
const admin = require("../controllers/admin/royal.controller");
const client = require("../controllers/client/royal.controller");

const call = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { headersSent: false, status: () => res, json: (body) => resolve(body) };
    Promise.resolve(handler({ query: {}, body: {}, ip: "127.0.0.1", admin: { _id: new mongoose.Types.ObjectId(), email: "t@test" }, ...req }, res)).catch(reject);
  });

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
});
test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("defaults: bottom bar Rooms, Moments, Messages, Profile; 6 top items", async () => {
  const bottom = await call(admin.appNav.list, { query: { bar: "bottom" } });
  assert.deepEqual(bottom.data.items.map((i) => `${i.label}:${i.screen}`), ["Rooms:party", "Moments:moments", "Messages:messages", "Profile:me"]);
  assert.equal(bottom.data.items.some((i) => i.isCenter), false);
  const top = await call(admin.appNav.list, { query: { bar: "top" } });
  assert.deepEqual(top.data.items.map((i) => `${i.screen}:${i.placement}`), ["myRoom:tab", "party:tab", "live:tab", "games:tab", "search:button", "create:button"]);
  //a second read does not add them again
  await call(admin.appNav.list, { query: { bar: "bottom" } });
  assert.equal(await AppNavItem.countDocuments({ bar: "bottom" }), 4);
});

test("admin adds, edits, hides, disables, reorders and deletes; the app sees visible items only", async () => {
  const added = await call(admin.appNav.create, { body: { bar: "bottom", label: "Games", screen: "games", iconName: "sports_esports", badge: "NEW" } });
  assert.equal(added.status, true, added.message);
  const badLink = await call(admin.appNav.create, { body: { bar: "top", label: "Site", screen: "link", link: "http://x" } });
  assert.equal(badLink.status, false);
  const link = await call(admin.appNav.create, { body: { bar: "top", label: "Site", screen: "link", link: "https://example.com" } });
  assert.equal(link.status, true);

  const id = String(added.data._id);
  const edited = await call(admin.appNav.update, { query: { id }, body: { label: "Play", isEnabled: "false", disabledMessage: "Soon" } });
  assert.equal(edited.data.label, "Play");
  assert.equal(edited.data.isEnabled, false);

  //moving the centre: only one centre at a time
  await call(admin.appNav.update, { query: { id }, body: { isCenter: "true" } });
  const centres = await AppNavItem.find({ bar: "bottom", isCenter: true }).lean();
  assert.deepEqual(centres.map((c) => String(c._id)), [id]);

  const meItem = await AppNavItem.findOne({ bar: "bottom", screen: "me" }).lean();
  await call(admin.appNav.update, { query: { id: String(meItem._id) }, body: { isVisible: "false" } });
  let app = await call(client.appNav, { query: {}, user: { userId: new mongoose.Types.ObjectId() } });
  const cfg = app.data;
  assert.ok(!cfg.bottom.items.some((i) => i.screen === "me"), "hidden item not sent");
  assert.equal(cfg.bottom.items.find((i) => String(i._id) === id).isEnabled, false, "disabled item is sent greyed");
  assert.ok(cfg.top.items.some((i) => i.screen === "link" && i.link === "https://example.com"));
  assert.ok(cfg.version);

  const order = (await AppNavItem.find({ bar: "bottom" }).sort({ sort: 1 }).lean()).map((i) => String(i._id)).reverse();
  await call(admin.appNav.reorder, { body: { bar: "bottom", ids: order.join(",") } });
  assert.deepEqual((await AppNavItem.find({ bar: "bottom" }).sort({ sort: 1 }).lean()).map((i) => String(i._id)), order);

  const del = await call(admin.appNav.remove, { query: { id } });
  assert.equal(del.status, true);
  assert.equal(await AppNavItem.countDocuments({ _id: id }), 0);
});

test("the bottom bar always keeps one visible page and at most 7 items", async () => {
  const pages = await AppNavItem.find({ bar: "bottom", isVisible: true }).lean();
  for (const p of pages.slice(0, -1)) await call(admin.appNav.update, { query: { id: String(p._id) }, body: { isVisible: "false" } });
  const last = pages[pages.length - 1];
  const refused = await call(admin.appNav.update, { query: { id: String(last._id) }, body: { isVisible: "false" } });
  assert.equal(refused.status, false);
  const refusedDelete = await call(admin.appNav.remove, { query: { id: String(last._id) } });
  assert.equal(refusedDelete.status, false);
  for (const p of pages) await call(admin.appNav.update, { query: { id: String(p._id) }, body: { isVisible: "true" } });
  let added = 0;
  let r;
  do {
    r = await call(admin.appNav.create, { body: { bar: "bottom", label: `X${added}`, screen: "search" } });
    if (r.status) added++;
  } while (r.status && added < 10);
  assert.equal(await AppNavItem.countDocuments({ bar: "bottom", isVisible: true }), 7);
});

test("bar look: background picture and colours; bad colours are refused", async () => {
  const bad = await call(admin.appNav.style, { query: { bar: "top" }, body: { backgroundColor: "red" } });
  assert.equal(bad.status, false);
  const ok = await call(admin.appNav.style, { query: { bar: "top" }, body: { backgroundColor: "#112233", activeColor: "#FFC83D" } });
  assert.equal(ok.status, true, ok.message);
  const app = await call(client.appNav, { query: {}, user: { userId: new mongoose.Types.ObjectId() } });
  assert.equal(app.data.top.style.backgroundColor, "#112233");
  assert.equal(await AppNavStyle.countDocuments({ bar: "top" }), 1);
});
