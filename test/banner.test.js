//App banners: the shipped Party banner is seeded once, the app gets active banners in order, admin create / delete.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");

global.settingJSON = {};

const url = process.env.TEST_MONGO_URL_BANNER || "mongodb://127.0.0.1:27017/dreamlive_banner_test";
if (!/test/i.test(url)) throw new Error("Refusing to run: test database URL must contain 'test'");

const Banner = require("../models/banner.model");
const admin = require("../controllers/admin/royal.controller");
const client = require("../controllers/client/royal.controller");

//minimal express stand-ins
const call = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { headersSent: false, status: () => res, json: (body) => resolve(body) };
    Promise.resolve(handler({ query: {}, body: {}, ip: "127.0.0.1", admin: { _id: new mongoose.Types.ObjectId(), email: "t@test" }, ...req }, res)).catch(reject);
  });

const tmpUpload = () => {
  const p = path.join(__dirname, `../storage/test-banner-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "x");
  return p;
};

test.before(async () => {
  await mongoose.connect(url, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Banner.init();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("the shipped Party banner is seeded once and served to the app", async () => {
  await require("../util/royalDefaults")();
  await require("../util/royalDefaults")();
  const all = await Banner.find().lean();
  assert.equal(all.length, 1);
  assert.equal(all[0].image, "storage/banners/party-default.jpg");
  assert.ok(fs.existsSync(path.join(__dirname, "..", all[0].image)));
});

test("admin create, list order, inactive hidden from the app, delete removes the picture", async () => {
  await assert.equal((await call(admin.banner.create, { body: { title: "No picture" } })).message, "Choose the banner picture.");
  const badLink = tmpUpload();
  assert.match((await call(admin.banner.create, { files: { image: [{ path: badLink }] }, body: { link: "javascript:alert(1)" } })).message, /https:\/\//);
  assert.equal(fs.existsSync(badLink), false); //rejected upload is cleaned up

  const first = await call(admin.banner.create, { files: { image: [{ path: tmpUpload() }] }, body: { title: "Top", sort: "-1", link: "https://example.com" } });
  assert.equal(first.status, true);
  const hidden = await call(admin.banner.create, { files: { image: [{ path: tmpUpload() }] }, body: { title: "Off", isActive: "false" } });

  const forApp = await call(client.banners, { query: { placement: "party" } });
  assert.deepEqual(forApp.data.map((b) => b.title), ["Top", "Live chat room"]);
  assert.equal(forApp.data[0].link, "https://example.com");

  const pic = path.join(__dirname, "..", hidden.data.image);
  assert.equal((await call(admin.banner.remove, { query: { id: String(hidden.data._id) } })).status, true);
  assert.equal(await Banner.exists({ _id: hidden.data._id }), null);
  assert.equal(fs.existsSync(pic), false);
  await call(admin.banner.remove, { query: { id: String(first.data._id) } });
});

test("placements and dates: Party / Message / both, scheduled and expired banners stay out of the app", async () => {
  await Banner.deleteMany({});
  const day = 24 * 3600 * 1000;
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  const make = (body) => call(admin.banner.create, { files: { image: [{ path: tmpUpload() }] }, body });

  assert.match((await make({ title: "Nowhere", placements: "nope" })).message, /Party, Message or both/);
  assert.match((await make({ title: "Backwards", startAt: iso(2 * day), endAt: iso(day) })).message, /after the start/);

  await make({ title: "Both", placements: "party,message", sort: "1" });
  await make({ title: "Message only", placements: "message", sort: "2", endAt: iso(day) });
  await make({ title: "Tomorrow", placements: "party", startAt: iso(day) });
  const expired = await make({ title: "Old", placements: "party", startAt: iso(-3 * day), endAt: iso(2 * day) });
  await Banner.updateOne({ _id: expired.data._id }, { $set: { endAt: new Date(Date.now() - day) } });

  const titles = async (placement) => (await call(client.banners, { query: { placement } })).data.map((b) => b.title);
  assert.deepEqual(await titles("party"), ["Both"]);
  assert.deepEqual(await titles("message"), ["Both", "Message only"]);

  //no expiry: an empty end date clears it
  const upd = await call(admin.banner.update, { query: { id: String(expired.data._id) }, body: { endAt: "" } });
  assert.equal(upd.data.endAt, null);
  assert.deepEqual(await titles("party"), ["Old", "Both"]); //order 0 before 1
});

test("a banner saved with the old single placement moves to placements, without expiry", async () => {
  await Banner.collection.insertOne({ placement: "party", title: "Legacy", image: "storage/x.jpg", isActive: true, sort: 9, createdAt: new Date(), updatedAt: new Date() });
  await require("../util/royalDefaults")();
  const legacy = await Banner.collection.findOne({ title: "Legacy" });
  assert.deepEqual([legacy.placements, legacy.endAt, legacy.placement], [["party"], null, undefined]);
  assert.ok(legacy.startAt);
});
