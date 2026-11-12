//express
const express = require("express");
const app = express();

//cors
const cors = require("cors");
app.use(cors());
app.use(express.json());

app.set("trust proxy", true);

//logging middleware
const logger = require("morgan");
app.use(logger("dev"));

//path
const path = require("path");

//fs
const fs = require("fs");

//environment
const { validateEnv, getPort } = require("./config/env");
validateEnv();

//socket io
const http = require("http");
const server = http.createServer(app);
global.io = require("socket.io")(server);
const isRedisAvailable = require("./util/isRedisAvailable");

//connection.js
const db = require("./util/connection");

//Declare global variable
global.settingJSON = {};

//Declare the function as a global variable to update the setting.js file
global.updateSettingFile = (settingData) => {
  const settingJSON = JSON.stringify(settingData, null, 2);
  fs.writeFileSync(path.join(__dirname, "setting.js"), `module.exports = ${settingJSON};`, "utf8");

  global.settingJSON = settingData; // Update global variable
  console.log("Settings file updated.");
};

//Step 1: Import initializeSettings
const initializeSettings = require("./util/initializeSettings");

async function startServer() {
  console.log("🔄 Initializing settings...");
  await initializeSettings();
  console.log("✅ Settings Loaded");

  app.get("/.well-known/assetlinks.json", (req, res) => {
    res.setHeader("Content-Type", "application/json");
    return res.status(200).json(global?.settingJSON?.androidAssetLinks || []);
  });

  app.get("/.well-known/apple-app-site-association", (req, res) => {
    res.setHeader("Content-Type", "application/json");
    return res.status(200).json(global?.settingJSON?.appleAppSiteAssociation || {});
  });

  //Step 2: Require all other modules after settings are initialized
  const routes = require("./routes/route");
  app.use("/api", routes);

  require("./socket");

  //hourly: remove expired display roles (badges / frames)
  const cron = require("node-cron");
  const { expireRoles } = require("./util/role.service");
  cron.schedule("0 * * * *", () => expireRoles().catch((error) => console.error("expireRoles failed:", error?.message)));
  //every minute: timed bans that ran out are lifted (accounts unblocked)
  const banSvc = require("./util/ban.service");
  banSvc.refreshIps().catch((error) => console.error("ban ip cache failed:", error?.message));
  cron.schedule("* * * * *", () => banSvc.sweep().catch((error) => console.error("ban sweep failed:", error?.message)));
  const { expireEquipped } = require("./util/store.service");
  const { expireAll: expireMemberships } = require("./util/membership.service");
  cron.schedule("5 * * * *", () => Promise.all([expireEquipped(), expireMemberships()]).catch((error) => console.error("expiry jobs failed:", error?.message)));

  //first start: default nobility/SVIP plans and medals (all editable in the admin panel)
  require("./util/royalDefaults")().catch((error) => console.error("royal defaults failed:", error?.message));
  require("./util/familyLevel.service").ensureDefaults().catch((error) => console.error("agency levels failed:", error?.message));

  //weekly CP rewards: defaults once, then settle every Monday 00:10 IST (and now, if a week was missed)
  const cpRank = require("./util/cpRank.service");
  const settleCp = () =>
    cpRank
      .settleLastWeek()
      .then((r) => !r.alreadySettled && console.log(`CP week settled: ${r.couples} couples`))
      .catch((error) => console.error("CP week settle failed:", error?.message));
  cpRank.ensureDefaults().then(settleCp).catch((error) => console.error("CP defaults failed:", error?.message));
  cron.schedule("10 0 * * 1", settleCp, { timezone: "Asia/Kolkata" });

  //Weekly Star: same pattern, Monday 00:15 IST
  const weeklyStar = require("./util/weeklyStar.service");
  const settleStar = () =>
    weeklyStar
      .settleLastWeek()
      .then((r) => !r.alreadySettled && console.log(`Weekly Star settled: ${r.giving} supporters, ${r.receiving} charm`))
      .catch((error) => console.error("Weekly Star settle failed:", error?.message));
  weeklyStar.ensureDefaults().then(settleStar).catch((error) => console.error("Weekly Star defaults failed:", error?.message));
  cron.schedule("15 0 * * 1", settleStar, { timezone: "Asia/Kolkata" });

  //party rooms: theme / sticker art, and lucky bags that expired with coins left go back to the sender
  const roomExtras = require("./util/roomExtras.service");
  roomExtras.ensureDefaults().catch((error) => console.error("room defaults failed:", error?.message));
  cron.schedule("* * * * *", () => roomExtras.refundExpiredBags().catch((error) => console.error("lucky bag refund failed:", error?.message)));

  //Guild Reward: mic minutes of everyone on a party-room seat, every minute; default tasks on first start
  const guildReward = require("./util/guildReward.service");
  guildReward.ensureDefaults().catch((error) => console.error("guild reward defaults failed:", error?.message));
  require("./util/roomReward.service").ensureDefaults().catch((error) => console.error("room reward tiers failed:", error?.message));
  //Emoji Chatroom: default packs (normal emojis and the bundled animated stickers) on first start
  require("./util/emoji.service").ensureDefaults().catch((error) => console.error("emoji packs failed:", error?.message));
  //Ranking rewards: pay the top 3 of each finished day / week / month (every 5 minutes, once per period)
  cron.schedule("*/10 * * * * *", () => require("./util/game.service").sweep().catch((error) => console.error("game sweep failed:", error?.message)));
  cron.schedule("*/5 * * * *", () => require("./util/rankReward.service").settleDue().catch((error) => console.error("rank rewards failed:", error?.message)));
  //User Salary: policy tables, and last month paid on the 1st (India time)
  const salarySvc = require("./util/salary.service");
  salarySvc.ensureDefaults().catch((error) => console.error("salary policies failed:", error?.message));
  cron.schedule("20 0 1 * *", () => salarySvc.autoSettle().then((r) => r && console.log("Salary paid:", JSON.stringify(r))).catch((error) => console.error("salary settle failed:", error?.message)), { timezone: "Asia/Kolkata" });
  cron.schedule("* * * * *", () => guildReward.tick().catch((error) => console.error("host timing tick failed:", error?.message)));

  app.use("/storage", express.static(path.join(__dirname, "storage")));

  db.on("error", () => {
    console.log("Connection Error: ");
  });

  db.once("open", async () => {
    console.log("Mongo: successfully connected to db");
  });

  //Schedule background chat jobs only when Redis is reachable.
  const redisHost = process.env.REDIS_HOST || "127.0.0.1";
  const redisPort = Number(process.env.REDIS_PORT || 6379);
  if (await isRedisAvailable()) {
    const scheduleChatJob = require("./worker/bullRandomChatJob");
    scheduleChatJob();
  } else {
    console.warn(`Redis unavailable at ${redisHost}:${redisPort}; background chat queue is disabled.`);
  }

  app.get("/health", (req, res) => {
    const connected = db.readyState === 1;
    res.status(connected ? 200 : 503).json({ status: connected ? "ok" : "unavailable", database: connected ? "connected" : "disconnected" });
  });

  //Step 3: Start Server after all setup is done
  const port = getPort();
  server.listen(port, () => {
    console.log("Server listening on port " + port);
  });
}

//Run server startup
startServer().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});

process.on("SIGTERM", () => {
  console.log("SIGTERM received. Closing HTTP server.");
  server.close(() => process.exit(0));
});
