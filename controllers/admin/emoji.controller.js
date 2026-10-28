const svc = require("../../util/emoji.service");
const roleSvc = require("../../util/role.service");
const { deleteFile } = require("../../util/deletefile");

const filesOf = (req, field) => (req.files?.[field] || []).map((f) => f.path.replace(/\\/g, "/"));

//known errors answer with status false (and drop uploaded files); anything else is a 500
const action = (name, fn) => async (req, res) => {
  try {
    const data = await fn(req);
    return res.status(200).json({ status: true, message: data?.__message || "Success", data: data?.__message ? data.data : data });
  } catch (error) {
    [...filesOf(req, "images"), ...filesOf(req, "icon")].forEach((f) => deleteFile({ path: f }));
    if (error instanceof svc.EmojiError) return res.status(200).json({ status: false, message: error.message });
    console.error(`emoji.${name}`, error);
    return res.status(500).json({ status: false, message: "Internal Server Error" });
  }
};
const actor = (req) => roleSvc.actorOf(req);

//Emoji Chatroom: packs
exports.packs = action("packs", () => svc.adminPacks());
exports.createPack = action("createPack", async (req) => {
  const p = await svc.savePack(null, req.body || {}, filesOf(req, "icon")[0] || "");
  await roleSvc.audit(actor(req), "emoji.pack.create", "EmojiPack", p._id, { name: p.name }, req.ip);
  return { __message: `Pack ${p.name} created.`, data: p };
});
exports.updatePack = action("updatePack", async (req) => {
  const p = await svc.savePack(req.query.id, req.body || {}, filesOf(req, "icon")[0] || "");
  await roleSvc.audit(actor(req), "emoji.pack.update", "EmojiPack", p._id, { name: p.name, isActive: p.isActive }, req.ip);
  return { __message: `Pack ${p.name} saved.`, data: p };
});
exports.deletePack = action("deletePack", async (req) => {
  const p = await svc.removePack(req.query.id);
  await roleSvc.audit(actor(req), "emoji.pack.delete", "EmojiPack", p._id, { name: p.name }, req.ip);
  return { __message: `Pack ${p.name} deleted.`, data: p };
});

//emojis of a pack
exports.emojis = action("emojis", (req) => svc.adminEmojis(req.query.packId));
exports.addText = action("addText", async (req) => {
  const r = await svc.addText(req.body?.packId, req.body?.text);
  await roleSvc.audit(actor(req), "emoji.add", "EmojiPack", req.body?.packId, r, req.ip);
  return { __message: `${r.added} emoji${r.added === 1 ? "" : "s"} added${r.skipped ? `, ${r.skipped} already in the pack` : ""}.`, data: r };
});
exports.addFiles = action("addFiles", async (req) => {
  const r = await svc.addFiles(req.body?.packId, filesOf(req, "images"), req.body?.type);
  await roleSvc.audit(actor(req), "emoji.upload", "EmojiPack", req.body?.packId, r, req.ip);
  return { __message: `${r.added} added.`, data: r };
});
exports.updateEmoji = action("updateEmoji", (req) => svc.updateEmoji(req.query.id, req.body || {}));
exports.deleteEmojis = action("deleteEmojis", async (req) => {
  const r = await svc.removeEmojis(req.body?.ids || req.query.id);
  await roleSvc.audit(actor(req), "emoji.delete", "Emoji", null, r, req.ip);
  return { __message: `${r.removed} deleted.`, data: r };
});
