const firebaseAdmin = require("../util/privateKey"); //promise of the initialised firebase-admin
const User = require("../models/user.model");
const dm = require("../util/dm.service");

const parse = (data) => {
  if (data && typeof data === "object") return data;
  try {
    return JSON.parse(data || "{}");
  } catch (_) {
    return {};
  }
};

const SEND_INTERVAL_MS = 350;

//User-to-user chat events. The socket is bound to a user only after a verified Firebase ID token
//(dmAuth); later payloads never decide who the sender is.
module.exports = (socket) => {
  const fail = (message, clientId) => socket.emit("dmError", { message, clientId: clientId || "" });

  socket.on("dmAuth", async (data) => {
    try {
      const { idToken } = parse(data);
      if (!idToken) return fail("idToken is required.");
      const decoded = await (await firebaseAdmin).auth().verifyIdToken(idToken);
      const user = await User.findOne({ firebaseUid: decoded.uid }).select("_id isBlock").lean();
      if (!user || user.isBlock) return fail("User is not allowed.");
      if (socket.data.dmUserId && socket.data.dmUserId !== String(user._id)) socket.leave(dm.dmRoom(socket.data.dmUserId));
      socket.data.dmUserId = String(user._id);
      socket.join(dm.dmRoom(user._id));
      socket.emit("dmReady", { userId: String(user._id) });
    } catch (error) {
      console.error("dmAuth", error?.message);
      fail("Could not connect the chat.");
    }
  });

  socket.on("dmSend", async (data) => {
    const { toUserId, text, image, clientId } = parse(data);
    const me = socket.data.dmUserId;
    if (!me) return fail("Chat is not connected yet.", clientId);
    const now = Date.now();
    if (socket.data.dmLastSendAt && now - socket.data.dmLastSendAt < SEND_INTERVAL_MS) return fail("You are sending too fast.", clientId);
    socket.data.dmLastSendAt = now;
    try {
      const r = await dm.send({ senderId: me, receiverId: toUserId, text, image, clientId });
      socket.emit("dmAck", { clientId: clientId || "", message: r.message });
    } catch (error) {
      if (error instanceof dm.DmError) return fail(error.message, clientId);
      console.error("dmSend", error?.message);
      fail("Message not sent, try again.", clientId);
    }
  });

  //"typing…" for the other person (not stored)
  socket.on("dmTyping", (data) => {
    const me = socket.data.dmUserId;
    const { toUserId } = parse(data);
    if (!me || !toUserId) return;
    io.in(dm.dmRoom(toUserId)).emit("dmTyping", { from: me });
  });

  socket.on("dmRead", async (data) => {
    const me = socket.data.dmUserId;
    const { userId } = parse(data);
    if (!me || !userId) return;
    await dm.markRead({ me, other: userId }).catch((e) => console.error("dmRead", e?.message));
  });
};
