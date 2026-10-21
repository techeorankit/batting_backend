//Display roles (badges, frames, medals). These are decorations only: they never grant
//admin-panel or API permissions — those come from Admin / SubAdmin roles.
//
//priority: the highest active role decides which frame the user wears.
//restricted: only the main admin (not sub-admins) may grant or revoke it.
//The mobile app ships the artwork for every key in assets/roles (frame_<key>.png, medal_<key>.png).
const DISPLAY_ROLES = {
  global_official: { label: "Global Official", priority: 100, restricted: true, frame: true, medal: true },
  official: { label: "Official", priority: 90, restricted: true, frame: true, medal: true },
  super_admin: { label: "Super Admin", priority: 80, restricted: true, frame: true, medal: true },
  admin: { label: "Admin", priority: 70, restricted: true, frame: true, medal: true },
  manager: { label: "Manager", priority: 60, restricted: true, frame: false, medal: false },
  bd_leader: { label: "BD Leader", priority: 55, restricted: false, frame: true, medal: true, assetKey: "bd" },
  bd: { label: "BD", priority: 50, restricted: false, frame: true, medal: true },
  super_coin_seller: { label: "Super Coin Seller", priority: 40, restricted: false, frame: false, medal: true },
  coin_seller: { label: "Coin Seller", priority: 30, restricted: false, frame: false, medal: true },
  agency_owner: { label: "Agency Owner", priority: 20, restricted: false, frame: false, medal: false },
};

const ROLE_KEYS = Object.keys(DISPLAY_ROLES);

const roleCatalogue = () =>
  ROLE_KEYS.map((key) => ({
    key,
    label: DISPLAY_ROLES[key].label,
    priority: DISPLAY_ROLES[key].priority,
    restricted: DISPLAY_ROLES[key].restricted,
    frame: DISPLAY_ROLES[key].frame,
    medal: DISPLAY_ROLES[key].medal,
    assetKey: DISPLAY_ROLES[key].assetKey || key,
  }));

//sorted highest priority first
const sortRoles = (keys) => [...new Set(keys)].filter((k) => DISPLAY_ROLES[k]).sort((a, b) => DISPLAY_ROLES[b].priority - DISPLAY_ROLES[a].priority);

module.exports = { DISPLAY_ROLES, ROLE_KEYS, roleCatalogue, sortRoles };
