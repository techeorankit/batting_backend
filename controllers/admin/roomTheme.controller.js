const svc = require("../../util/roomTheme.service");
const roleSvc = require("../../util/role.service");
const { deleteFile } = require("../../util/deletefile");

const imageOf = (req) => {
  const f = req.files?.image?.[0] || (req.file?.fieldname === "image" ? req.file : null);
  return f ? f.path.replace(/\\/g, "/") : "";
};

//known errors answer with status false (and drop an uploaded picture); anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    const pic = imageOf(req);
    if (pic) deleteFile({ path: pic });
    if (error instanceof svc.RoomThemeError) return res.status(200).json({ status: false, message: error.message });
    console.error(`roomTheme.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);
const who = (req) => actor(req)?.email || "admin";

//Chatroom Theme: the theme library and the default
exports.library = action("library", () => svc.library());
exports.addTheme = action("addTheme", async (req) => {
  const t = await svc.addTheme({ name: req.body?.name, image: imageOf(req) });
  await roleSvc.audit(actor(req), "roomTheme.add", "RoyalConfig", null, { key: t.key, name: t.name }, req.ip);
  return { __message: `Theme ${t.name} added.`, data: t };
});
exports.updateTheme = action("updateTheme", async (req) => {
  const t = await svc.updateTheme(req.query.key, { name: req.body?.name, image: imageOf(req), isActive: req.body?.isActive });
  await roleSvc.audit(actor(req), "roomTheme.update", "RoyalConfig", null, { key: t.key, name: t.name, isActive: t.isActive }, req.ip);
  return { __message: `Theme ${t.name} saved.`, data: t };
});
exports.removeTheme = action("removeTheme", async (req) => {
  const t = await svc.removeTheme(req.query.key);
  await roleSvc.audit(actor(req), "roomTheme.delete", "RoyalConfig", null, { key: t.key, name: t.name }, req.ip);
  return { __message: `Theme ${t.name} deleted.`, data: t };
});
exports.setDefault = action("setDefault", async (req) => {
  const t = await svc.setDefault(req.body?.key);
  await roleSvc.audit(actor(req), "roomTheme.default", "RoyalConfig", null, { key: t.key, name: t.name }, req.ip);
  return { __message: `${t.name} is now the default theme.`, data: t };
});
exports.applyDefaultToAll = action("applyDefaultToAll", async (req) => {
  const r = await svc.applyDefaultToAll();
  await roleSvc.audit(actor(req), "roomTheme.applyDefault", "VoiceRoom", null, r, req.ip);
  return { __message: `${r.rooms} rooms now use the default theme.`, data: r };
});

//one room's theme
exports.rooms = action("rooms", (req) => svc.rooms(req.query));
exports.setRoom = action("setRoom", async (req) => {
  const r = await svc.setRoom({ roomId: req.body?.roomId, key: req.body?.key, image: imageOf(req), by: who(req) });
  await roleSvc.audit(actor(req), "roomTheme.room", "VoiceRoom", null, { roomId: r.roomId, key: r.background.key }, req.ip);
  return { __message: `Theme set on room ${r.name || r.roomId}.`, data: r };
});
exports.clearRoom = action("clearRoom", async (req) => {
  const r = await svc.clearRoom(req.body?.roomId);
  await roleSvc.audit(actor(req), "roomTheme.roomClear", "VoiceRoom", null, { roomId: r.roomId }, req.ip);
  return { __message: `Room ${r.name || r.roomId} is back to the owner's / default theme.`, data: r };
});
