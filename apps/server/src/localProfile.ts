import { SAVE_TAGS } from "@mcity/shared";
import type { JsonObject } from "@mcity/shared/dist/types.js";
import { encodeAsciiCodes } from "./commandHandlers/encoding.js";
import type { SaveRepository } from "./repository.js";
import { DEFAULT_CITY_NAME } from "./saveDefaults/constants.js";

const LOCAL_PROFILE_NAME_MAX_LENGTH = 32;
const LOCAL_CITY_NAME_MAX_LENGTH = 32;
const LOCAL_PROFILE_PICTURE_MAX_BYTES = 2 * 1024 * 1024;
const LOCAL_RESOURCE_ADJUSTMENT_MAX = 999_999_999;
export const LOCAL_PROFILE_PICTURE_MIME_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp"
]);

export interface LocalResourcesResponse {
  ok: true;
  money: number;
  gold: number;
  paidGold: number;
  xp: number;
  level: number;
  minXp: number;
  maxXp: number;
  companyValue: number;
}

export interface LocalProfilePictureUpload {
  mimeType: string;
  bytes: Buffer;
}

export interface LocalProfileUpdate {
  clearPicture: boolean;
  picture?: LocalProfilePictureUpload;
}

export function applyLocalProfileUpdate(
  repository: SaveRepository,
  payload: Record<string, unknown>
): LocalProfileUpdate {
  const user = repository.ensureDefaultUser();
  const currentProfile = getLocalProfile(repository);
  const userName = payload.userName === undefined
    ? currentProfile.userName
    : sanitizeLocalProfileName(payload.userName);
  const cityName = payload.cityName === undefined
    ? currentProfile.cityName
    : sanitizeLocalCityName(payload.cityName);
  const shouldClearProfilePicture = payload.clearProfilePicture === true || payload.clearProfilePicture === "true";
  const profilePictureUpload = !shouldClearProfilePicture &&
    typeof payload.profilePictureDataUrl === "string" &&
    payload.profilePictureDataUrl.trim().length > 0
    ? parseLocalProfilePicture(payload.profilePictureDataUrl)
    : undefined;

  repository.updateDefaultUserName(userName);
  const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
  const profile = getUniverseProfile(universe);
  if (profile) {
    profile.userName = userName;
    profile.cityname = cityName;
    profile.cityNameCodes = encodeAsciiCodes(cityName);
    repository.setDocument(user.id, SAVE_TAGS.universe, universe);
  }

  return { clearPicture: shouldClearProfilePicture, picture: profilePictureUpload };
}

function sanitizeLocalProfileName(value: unknown): string {
  const normalized = String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LOCAL_PROFILE_NAME_MAX_LENGTH);
  return normalized.length > 0 ? normalized : "Mayor";
}

function sanitizeLocalCityName(value: unknown): string {
  const normalized = String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LOCAL_CITY_NAME_MAX_LENGTH);
  return normalized.length > 0 ? normalized : DEFAULT_CITY_NAME;
}

export function getLocalProfile(repository: SaveRepository): { userName: string; cityName: string } {
  const user = repository.ensureDefaultUser();
  try {
    const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
    const profile = getUniverseProfile(universe);
    const userName = sanitizeLocalProfileName(profile?.userName ?? user.name);
    const cityName = sanitizeLocalCityName(profile?.cityname ?? DEFAULT_CITY_NAME);
    return { userName, cityName };
  } catch {
    return {
      userName: sanitizeLocalProfileName(user.name),
      cityName: DEFAULT_CITY_NAME
    };
  }
}

export function createLocalResourcesResponse(repository: SaveRepository, levelXpThresholds: number[]): LocalResourcesResponse {
  const profile = getLocalPlayerUniverseProfile(repository);
  const xp = readWholeNumber(profile.exp, 0);
  const explicitLevel = readWholeNumber(profile.level, 0);
  const level = Math.max(explicitLevel, getLevelFromXp(xp, levelXpThresholds));
  const xpBounds = getLevelXpBounds(level, levelXpThresholds);
  return {
    ok: true,
    money: readWholeNumber(profile.DCCoins, 0),
    gold: readWholeNumber(profile.DCCash, 0),
    paidGold: readWholeNumber(profile.DCCashPaid, 0),
    xp,
    level,
    minXp: xpBounds.minXp,
    maxXp: xpBounds.maxXp,
    companyValue: readWholeNumber(profile.companyValue, 0)
  };
}

export function adjustLocalResources(
  repository: SaveRepository,
  levelXpThresholds: number[],
  cashToCoins: number,
  payload: Record<string, unknown>
): LocalResourcesResponse {
  const resource = String(payload.resource ?? "").trim().toLowerCase();
  const delta = parseResourceDelta(payload.delta);
  if (!["money", "gold", "xp"].includes(resource)) {
    throw new Error("Resource must be money, gold, or xp.");
  }

  const user = repository.ensureDefaultUser();
  const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
  const profile = getUniverseProfile(universe);
  if (!profile) {
    throw new Error("Player profile is missing from the save.");
  }

  if (resource === "money") {
    const previousMoney = readWholeNumber(profile.DCCoins, 0);
    const money = clampWholeNumber(previousMoney + delta);
    profile.DCCoins = String(money);
    profile.companyValue = String(clampWholeNumber(readWholeNumber(profile.companyValue, 0) + money - previousMoney));
  } else if (resource === "gold") {
    const previousGold = readWholeNumber(profile.DCCash, 0);
    const gold = clampWholeNumber(previousGold + delta);
    const paidGold = clampWholeNumber(readWholeNumber(profile.DCCashPaid, 0) + delta);
    profile.DCCash = String(gold);
    profile.DCCashPaid = String(Math.min(paidGold, gold));
    profile.companyValue = String(
      clampWholeNumber(readWholeNumber(profile.companyValue, 0) + (gold - previousGold) * cashToCoins)
    );
  } else {
    const xp = clampWholeNumber(readWholeNumber(profile.exp, 0) + delta);
    const level = getLevelFromXp(xp, levelXpThresholds);
    const explicitLevel = readWholeNumber(profile.level, 0);
    profile.exp = String(xp);
    profile.level = String(delta < 0 ? level : Math.max(explicitLevel, level));
  }

  repository.setDocument(user.id, SAVE_TAGS.universe, universe);
  return createLocalResourcesResponse(repository, levelXpThresholds);
}

function getLocalPlayerUniverseProfile(repository: SaveRepository): JsonObject {
  const user = repository.ensureDefaultUser();
  const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
  const profile = getUniverseProfile(universe);
  if (!profile) {
    throw new Error("Player profile is missing from the save.");
  }

  return profile;
}

function parseResourceDelta(value: unknown): number {
  const delta = Number(value);
  if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
    throw new Error("Adjustment must be a non-zero whole number.");
  }
  if (Math.abs(delta) > LOCAL_RESOURCE_ADJUSTMENT_MAX) {
    throw new Error(`Adjustment must be between -${LOCAL_RESOURCE_ADJUSTMENT_MAX} and ${LOCAL_RESOURCE_ADJUSTMENT_MAX}.`);
  }

  return delta;
}

function readWholeNumber(value: unknown, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(0, Math.floor(parsed));
}

function clampWholeNumber(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.floor(value));
}

function getLevelFromXp(exp: number, levelXpThresholds: number[]): number {
  if (!Number.isFinite(exp) || exp < 0 || levelXpThresholds.length === 0) {
    return 1;
  }

  let level = 0;
  while (level < levelXpThresholds.length) {
    if (exp < levelXpThresholds[level]) {
      return Math.max(1, level);
    }
    level += 1;
  }

  return Math.max(1, levelXpThresholds.length);
}

function getLevelXpBounds(level: number, levelXpThresholds: number[]): { minXp: number; maxXp: number } {
  if (levelXpThresholds.length === 0) {
    return { minXp: 0, maxXp: 0 };
  }

  const normalizedLevel = Math.max(1, Math.floor(level));
  const minXp = levelXpThresholds[Math.min(normalizedLevel - 1, levelXpThresholds.length - 1)] ?? 0;
  const maxXp = levelXpThresholds[Math.min(normalizedLevel, levelXpThresholds.length - 1)] ?? minXp;
  return {
    minXp: clampWholeNumber(minXp),
    maxXp: Math.max(clampWholeNumber(minXp), clampWholeNumber(maxXp))
  };
}

function parseLocalProfilePicture(dataUrl: string): LocalProfilePictureUpload {
  const match = dataUrl.trim().match(/^data:(image\/(?:gif|jpeg|png|webp));base64,([a-z0-9+/=\r\n]+)$/i);
  if (!match) {
    throw new Error("Profile picture must be a PNG, JPEG, GIF, or WebP image.");
  }

  const mimeType = match[1].toLowerCase();
  if (!LOCAL_PROFILE_PICTURE_MIME_TYPES.has(mimeType)) {
    throw new Error("Profile picture must be a PNG, JPEG, GIF, or WebP image.");
  }

  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (bytes.length === 0 || bytes.length > LOCAL_PROFILE_PICTURE_MAX_BYTES) {
    throw new Error("Profile picture must be between 1 byte and 2 MB.");
  }

  if (!doesImageMagicMatchMime(bytes, mimeType)) {
    throw new Error("Profile picture data does not match its image type.");
  }

  return { mimeType, bytes };
}

function doesImageMagicMatchMime(bytes: Buffer, mimeType: string): boolean {
  if (mimeType === "image/png") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }

  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }

  if (mimeType === "image/gif") {
    const header = bytes.subarray(0, 6).toString("ascii");
    return header === "GIF87a" || header === "GIF89a";
  }

  if (mimeType === "image/webp") {
    return bytes.length >= 12 &&
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP";
  }

  return false;
}

export function markVipClubEmailSubmitted(repository: SaveRepository): void {
  const user = repository.ensureDefaultUser();
  const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
  const profile = getUniverseProfile(universe);
  if (!profile || String(profile.checkmail ?? "0") === "2") {
    return;
  }

  profile.checkmail = "1";
  repository.setDocument(user.id, SAVE_TAGS.universe, universe);
}

export function isVipClubEmailSubmitted(repository: SaveRepository): boolean {
  const user = repository.ensureDefaultUser();
  const universe = repository.getDocument<JsonObject>(user.id, SAVE_TAGS.universe);
  const profile = getUniverseProfile(universe);
  return String(profile?.checkmail ?? "0") !== "0";
}

function getUniverseProfile(universe: JsonObject): JsonObject | undefined {
  const root = universe.universe;
  if (!Array.isArray(root)) {
    return undefined;
  }

  return root.find(
    (entry): entry is JsonObject =>
      Boolean(entry && typeof entry === "object" && Array.isArray((entry as { Profile?: unknown }).Profile))
  );
}
