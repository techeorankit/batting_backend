const RoyalConfig = require("../models/royalConfig.model");

const TTL_MS = 30 * 1000;
let cache = null;
let cachedAt = 0;

//returns the settings document (created with defaults on first use), cached for 30 s
const getConfig = async () => {
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  let doc = await RoyalConfig.findOne({ key: "main" }).lean();
  if (!doc) {
    try {
      doc = (await RoyalConfig.create({ key: "main" })).toObject();
    } catch (error) {
      if (error?.code !== 11000) throw error;
      doc = await RoyalConfig.findOne({ key: "main" }).lean(); //created concurrently
    }
  }
  cache = doc;
  cachedAt = Date.now();
  return doc;
};

const updateConfig = async (set) => {
  const doc = await RoyalConfig.findOneAndUpdate({ key: "main" }, { $set: set }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }).lean();
  cache = doc;
  cachedAt = Date.now();
  return doc;
};

const clearCache = () => {
  cache = null;
};

module.exports = { getConfig, updateConfig, clearCache };
