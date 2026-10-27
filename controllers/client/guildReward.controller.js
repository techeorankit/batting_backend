const svc = require("../../util/guildReward.service");

const handle = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    if (error instanceof svc.GuildRewardError) return res.status(200).json({ status: false, message: error.message });
    console.error(`guildReward.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

//Room Reward: the trophy panel in party rooms
exports.tasks = handle("tasks", (req) => svc.tasksFor(req.user.userId));
exports.claim = handle("claim", async (req) => {
  const r = await svc.claim({ userId: req.user.userId, taskId: req.body?.taskId });
  return { __message: `Lv.${r.level} reward claimed: ${r.given.map((g) => g.name).join(", ") || "done"}`, data: r };
});

//Room owner / Room host reward tiers
const room = require("../../util/roomReward.service");
exports.roomTiers = handle("roomTiers", (req) => room.tiersFor(req.user.userId, req.query.track === "host" ? "host" : "owner"));
exports.roomAchievers = handle("roomAchievers", (req) => room.achievers({ tierId: req.query.tierId, start: req.query.start, limit: req.query.limit }));
exports.roomClaim = handle("roomClaim", async (req) => {
  const r = await room.claim({ userId: req.user.userId, tierId: req.body?.tierId });
  return { __message: `${r.label} reward claimed: ${r.given.map((g) => g.name).join(", ") || "done"}`, data: r };
});
