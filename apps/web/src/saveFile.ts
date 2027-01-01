import { SAVE_TAGS } from "@mcity/shared";
import type { JsonObject } from "@mcity/shared/dist/types.js";

export const SAVE_FILE_FORMAT = "mcity-save";

export interface SaveFile {
  format: typeof SAVE_FILE_FORMAT;
  version: 1;
  createdAt: string;
  userName: string;
  meta: Record<string, string>;
  /** Save documents by tag, each one as the JSON text stored in the database. */
  documents: Record<string, string>;
}

export interface SaveSummary {
  cityName: string;
  money: number;
  gold: number;
  xp: number;
  buildings: number;
}

// Only what belongs to the save itself; sessions and pictures stay out of save files.
export const SAVE_FILE_META_KEYS = ["save_schema_version", "game_config_defaults_version"];

/** Checks a save file before it is allowed to replace the current city. Throws with a readable reason. */
export function parseSaveFile(text: string): SaveFile {
  let raw: Partial<SaveFile>;
  try {
    raw = JSON.parse(text) as Partial<SaveFile>;
  } catch {
    throw new Error("El fitxer no és una partida vàlida.");
  }
  if (raw?.format !== SAVE_FILE_FORMAT || raw.version !== 1 || !raw.documents || typeof raw.documents !== "object") {
    throw new Error("El fitxer no és una partida de Millionaire City.");
  }

  const knownTags = new Set<string>(Object.values(SAVE_TAGS));
  const documents: Record<string, string> = {};
  for (const [tag, json] of Object.entries(raw.documents)) {
    if (!knownTags.has(tag) || typeof json !== "string") {
      throw new Error(`La partida conté dades desconegudes (${tag}).`);
    }
    try {
      JSON.parse(json);
    } catch {
      throw new Error(`La partida està malmesa (${tag}).`);
    }
    documents[tag] = json;
  }
  for (const tag of Object.values(SAVE_TAGS)) {
    if (documents[tag] === undefined) {
      throw new Error(`A la partida li falten dades (${tag}).`);
    }
  }
  summarizeUniverse(documents[SAVE_TAGS.universe]);

  const meta: Record<string, string> = {};
  for (const key of SAVE_FILE_META_KEYS) {
    const value = raw.meta?.[key];
    if (typeof value === "string") {
      meta[key] = value;
    }
  }

  return {
    format: SAVE_FILE_FORMAT,
    version: 1,
    createdAt: String(raw.createdAt ?? ""),
    userName: String(raw.userName ?? "Mayor").slice(0, 32) || "Mayor",
    meta,
    documents
  };
}

/** Reads the headline figures of a city. Throws if the city structure is not there. */
export function summarizeUniverse(universeJson: string): SaveSummary {
  const root = (JSON.parse(universeJson) as JsonObject).universe;
  const sections = Array.isArray(root) ? (root as JsonObject[]) : [];
  const profile = sections.find((entry) => Array.isArray(entry?.Profile));
  const world = sections.find((entry) => Array.isArray(entry?.World))?.World as JsonObject[] | undefined;
  const company = world?.find((entry) => Array.isArray(entry?.Company) && String(entry.whose ?? "0") === "0");
  if (!profile || !world || !company) {
    throw new Error("La partida no conté cap ciutat.");
  }
  return {
    cityName: String(profile.cityname ?? ""),
    money: Number(profile.DCCoins ?? 0),
    gold: Number(profile.DCCash ?? 0),
    xp: Number(profile.exp ?? 0),
    buildings: (company.Company as unknown[]).length
  };
}
