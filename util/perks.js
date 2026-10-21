//Turns the privilege labels admins write on SVIP / nobility plans into machine keys the app and server enforce.
const RULES = [
  ["mic_wave", /mic|sound wave/i],
  ["anti_ban", /anti-?ban/i],
  ["anti_blacklist", /blacklist/i],
  ["entry_effect", /entry/i],
  ["nameplate", /name ?plate/i],
  ["top_list", /top on|active user list|exclusive list/i],
  ["mini_card", /mini card/i],
  ["animated_avatar", /moving|gif|animated/i],
  ["chat_bubble", /bubble/i],
  ["special_id", /special id/i],
  ["vip_frame", /frame/i],
  ["noble_medal", /medal|badge/i],
];

const PERK_KEYS = RULES.map(([k]) => k);

const perksFromPrivileges = (privileges = []) => {
  const out = new Set();
  for (const label of privileges) {
    for (const [key, re] of RULES) if (re.test(String(label))) out.add(key);
  }
  return [...out];
};

module.exports = { PERK_KEYS, perksFromPrivileges };
