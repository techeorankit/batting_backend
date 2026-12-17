//Country tabs of the voice-room list. The admin picks the countries (Royal Settings); the app shows
//Hot / New / Global and then one tab per country. A room's country is the lower-case country name
//(set from the owner's country when the room is made; the admin can change it or set it to Global).
//"Global" lists every room whose country has no tab of its own (no country, Global, or another country).
const { getConfig } = require("./royalConfig");

class RoomCountryError extends Error {}

const DEFAULT_COUNTRIES = [
  { key: "india", name: "India", code: "IN", flag: "🇮🇳" },
  { key: "pakistan", name: "Pakistan", code: "PK", flag: "🇵🇰" },
  { key: "nepal", name: "Nepal", code: "NP", flag: "🇳🇵" },
  { key: "bangladesh", name: "Bangladesh", code: "BD", flag: "🇧🇩" },
];
const MAX_COUNTRIES = 30;
const GLOBAL = "global";

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

//flag emoji from a two-letter code (IN -> 🇮🇳)
const flagOf = (code) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "");

/** The tabs the admin set (the defaults until the setting is saved once). */
const countries = async () => {
  const config = await getConfig();
  const list = Array.isArray(config.roomCountries) ? config.roomCountries : DEFAULT_COUNTRIES;
  return list.map((c) => ({ key: c.key, name: c.name || c.key, code: c.code || "", flag: c.flag || flagOf(c.code || "") }));
};

/** Checks the admin's list: name and two-letter code, no repeats, at most 30. */
const normalize = (input) => {
  if (!Array.isArray(input)) throw new RoomCountryError("Countries must be a list.");
  if (input.length > MAX_COUNTRIES) throw new RoomCountryError(`At most ${MAX_COUNTRIES} country tabs.`);
  const seen = new Set();
  return input.map((c) => {
    const name = clean(c?.name, 40);
    const key = clean(c?.key || name, 40).toLowerCase();
    const code = clean(c?.code, 2).toUpperCase();
    if (!name || !key) throw new RoomCountryError("Every country tab needs a name.");
    if (key === GLOBAL) throw new RoomCountryError("Global is always shown; do not add it as a country.");
    if (seen.has(key)) throw new RoomCountryError(`${name} is in the list twice.`);
    seen.add(key);
    return { key, name, code, flag: clean(c?.flag, 16) || flagOf(code) };
  });
};

/** Mongo filter for a tab: one country, or Global (rooms whose country has no tab). */
const filterFor = async (country) => {
  const key = clean(country, 40).toLowerCase();
  if (!key) return {};
  if (key === GLOBAL) return { country: { $nin: (await countries()).map((c) => c.key) } };
  return { country: key };
};

/** A room's country as the admin sets it: "" / "global" = Global, otherwise a country name. */
const roomCountryValue = (value) => {
  const key = clean(value, 40).toLowerCase();
  return key === GLOBAL ? "" : key;
};

module.exports = { RoomCountryError, DEFAULT_COUNTRIES, GLOBAL, countries, normalize, filterFor, roomCountryValue, flagOf };
