const svc = require("../../util/guildReward.service");
const roleSvc = require("../../util/role.service");

//known errors answer with status false; anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.GuildRewardError) return res.status(200).json({ status: false, message: error.message });
    console.error(`guildReward.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

exports.tasks = action("tasks", () => svc.adminTasks());
exports.options = action("options", () => svc.options());

exports.createTask = action("createTask", async (req) => {
  const t = await svc.createTask(req.body || {});
  await roleSvc.audit(actor(req), "guildReward.create", "GuildRewardTask", t._id, { title: t.title }, req.ip);
  return { __message: `Lv.${t.level} "${t.title}" created.`, data: t };
});

exports.updateTask = action("updateTask", async (req) => {
  const t = await svc.updateTask(req.query.id, req.body || {});
  await roleSvc.audit(actor(req), "guildReward.update", "GuildRewardTask", t._id, { changed: Object.keys(req.body || {}) }, req.ip);
  return { __message: `Lv.${t.level} updated.`, data: t };
});

exports.deleteTask = action("deleteTask", async (req) => {
  const t = await svc.removeTask(req.query.id);
  await roleSvc.audit(actor(req), "guildReward.delete", "GuildRewardTask", t._id, { title: t.title }, req.ip);
  return { __message: `Level "${t.title}" deleted.`, data: t };
});

exports.claims = action("claims", (req) => svc.claims(req.query || {}));
exports.hostTimes = action("hostTimes", (req) => svc.hostTimes(req.query || {}));

// ───────── Room owner / Room host reward tiers ─────────
const room = require("../../util/roomReward.service");

exports.roomTiers = action("roomTiers", (req) => room.adminTiers(req.query.track));
exports.roomAchievers = action("roomAchievers", (req) => room.achievers({ tierId: req.query.tierId, start: req.query.start, limit: req.query.limit }));

exports.createRoomTier = action("createRoomTier", async (req) => {
  const t = await room.createTier(req.body || {});
  await roleSvc.audit(actor(req), "roomReward.create", "RoomRewardTier", t._id, { track: t.track, threshold: t.threshold }, req.ip);
  return { __message: `${t.track === "owner" ? "Room owner" : "Room host"} ${room.label(t.threshold)} tier created.`, data: t };
});

exports.updateRoomTier = action("updateRoomTier", async (req) => {
  const t = await room.updateTier(req.query.id, req.body || {});
  await roleSvc.audit(actor(req), "roomReward.update", "RoomRewardTier", t._id, { changed: Object.keys(req.body || {}) }, req.ip);
  return { __message: `${room.label(t.threshold)} tier updated.`, data: t };
});

exports.deleteRoomTier = action("deleteRoomTier", async (req) => {
  const t = await room.removeTier(req.query.id);
  await roleSvc.audit(actor(req), "roomReward.delete", "RoomRewardTier", t._id, { label: t.label }, req.ip);
  return { __message: `${t.label} tier deleted.`, data: t };
});
