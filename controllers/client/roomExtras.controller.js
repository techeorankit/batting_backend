const extras = require("../../util/roomExtras.service");
const { deleteFile } = require("../../util/deletefile");

//wraps a handler: RoomError becomes { status:false, message }, others are logged as 500
const handle = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req, res);
    return res.status(200).json({ status: true, message: "Success", ...(data && data.__message ? { message: data.__message } : {}), data: data && data.__message ? data.data : data });
  } catch (error) {
    if (req.file) deleteFile(req.file);
    if (error instanceof extras.RoomError) return res.status(200).json({ status: false, message: error.message });
    console.error(`roomExtras.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};

const me = (req) => req.user.userId;

exports.themes = handle("themes", () => extras.themes());
exports.stickers = handle("stickers", () => extras.stickers());
//Emoji Chatroom packs (normal emojis, pictures, animations) set in the admin panel
exports.emojis = handle("emojis", () => require("../../util/emoji.service").packs());

//room cover or custom theme background; the path is then saved with updateVoiceRoom
exports.uploadImage = handle("uploadImage", (req) => {
  if (!req.file) throw new extras.RoomError("Choose an image.");
  return { image: req.file.path.replace(/\\/g, "/") };
});

exports.contribution = handle("contribution", async (req) => {
  const svc = require("../../util/voiceRoom.service");
  const room = await svc.findRoom(req.query.roomId).select("_id").lean();
  if (!room) throw new extras.RoomError("Room not found.");
  return extras.contribution({ roomObjectId: room._id, period: req.query.period === "week" ? "week" : "today" });
});

exports.users = handle("users", (req) => extras.userLists({ roomId: req.query.roomId, userId: me(req) }));
exports.manageUser = handle("manageUser", (req) => extras.manageUser({ roomId: req.body?.roomId, userId: me(req), targetUserId: req.body?.targetUserId, action: req.body?.action }));

exports.invite = handle("invite", async (req) => {
  const r = await extras.invite({ roomId: req.body?.roomId, userId: me(req), userIds: req.body?.userIds });
  return { __message: r.invited ? `Invited ${r.invited} friend${r.invited > 1 ? "s" : ""}.` : "Nobody to invite.", data: r };
});

exports.luckyBagSend = handle("luckyBagSend", async (req) => {
  const r = await extras.sendLuckyBag({ roomId: req.body?.roomId, userId: me(req), total: req.body?.total, count: req.body?.count, requestId: req.body?.requestId });
  return { __message: r.duplicate ? "Already sent." : "Lucky bag sent!", data: r };
});

exports.luckyBagGrab = handle("luckyBagGrab", async (req) => {
  const r = await extras.grabLuckyBag({ bagId: req.body?.bagId, userId: me(req) });
  return { __message: `You got ${r.coins} coins!`, data: r };
});
