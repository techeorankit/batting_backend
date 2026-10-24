/**
 * Animated gifts (looping animated WebP, gift type 2) in an "Animated" category.
 *
 *   node scripts/addAnimatedGifts.js            add or update them (safe to run again)
 *   node scripts/addAnimatedGifts.js --remove   delete them and their category
 *
 * Artwork: scripts/seed-assets/gifts (copied to storage/gifts/animated). Gifts are matched by their
 * `filename`, so prices or images changed later in the admin panel are kept on later runs.
 */
const path = require("path");
const fs = require("fs");

const { validateEnv } = require("../config/env");
validateEnv();

const mongoose = require("mongoose");
const Gift = require("../models/gift.model");
const GiftCategory = require("../models/giftCategory.model");

const SOURCE = path.join(__dirname, "seed-assets", "gifts");
const TARGET = path.join(__dirname, "..", "storage", "gifts", "animated");
const CATEGORY = "Animated";
const PREFIX = "animated:";

async function add() {
  const manifest = JSON.parse(fs.readFileSync(path.join(SOURCE, "manifest.json"), "utf8"));
  fs.mkdirSync(TARGET, { recursive: true });
  for (const g of manifest) fs.copyFileSync(path.join(SOURCE, g.file), path.join(TARGET, g.file));

  const category = (await GiftCategory.findOne({ name: CATEGORY })) || (await GiftCategory.create({ name: CATEGORY }));
  let added = 0;
  for (const g of manifest) {
    const filename = `${PREFIX}${g.file}`;
    const image = `storage/gifts/animated/${g.file}`;
    const existing = await Gift.findOne({ filename }).select("_id").lean();
    if (existing) {
      //keep admin edits (price, category); only make sure it is visible and points at the file
      await Gift.updateOne({ _id: existing._id }, { $set: { image, type: 2, isDelete: false } });
    } else {
      await Gift.create({ giftCategoryId: category._id, type: 2, image, svgaImage: "", coin: g.coins, isDelete: false, filename });
      added++;
    }
  }
  console.log(`Animated gifts ready: ${manifest.length} (${added} new) in category "${CATEGORY}".`);
}

async function remove() {
  const { deletedCount } = await Gift.deleteMany({ filename: { $regex: `^${PREFIX}` } });
  const category = await GiftCategory.findOne({ name: CATEGORY }).select("_id").lean();
  if (category && !(await Gift.exists({ giftCategoryId: category._id }))) await GiftCategory.deleteOne({ _id: category._id });
  fs.rmSync(TARGET, { recursive: true, force: true });
  console.log(`Removed ${deletedCount} animated gifts.`);
}

(async () => {
  try {
    await mongoose.connect(process.env.MongoDb_Connection_String, { serverSelectionTimeoutMS: 10000 });
    if (process.argv.includes("--remove")) await remove();
    else await add();
  } catch (error) {
    console.error("Animated gifts failed:", error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
})();
