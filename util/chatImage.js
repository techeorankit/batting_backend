//Photos sent in chats (user-to-user and voice-room public chat). The app first uploads the picture
//(POST /api/client/royal/chat/image) and then sends only the stored path. Anything that is not a
//picture we stored is refused, so a message can never point at an outside link.
const CHAT_IMAGE = /^storage\/[\w.-]{1,80}\.(jpe?g|png|webp|gif)$/i;

const cleanChatImage = (value) => {
  const s = String(value || "").trim().replace(/\\/g, "/");
  return CHAT_IMAGE.test(s) && !s.includes("..") ? s : "";
};

module.exports = { cleanChatImage };
