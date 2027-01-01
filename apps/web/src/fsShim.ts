import { itemSwfNames, ruleFiles } from "../generated/gameData";

// Minimal read-only stand-in for "fs", limited to what the shared game code reads.
const RULES_MARKER = "/Datas/rules/";
const ITEMS_SUFFIX = "/Datas/Assets/items";

function ruleFile(filePath: string): string | undefined {
  const normalized = filePath.replace(/\\/g, "/");
  const index = normalized.lastIndexOf(RULES_MARKER);
  return index < 0 ? undefined : ruleFiles[normalized.slice(index + RULES_MARKER.length)];
}

function isItemsDirectory(filePath: string): boolean {
  return filePath.replace(/\\/g, "/").endsWith(ITEMS_SUFFIX);
}

function existsSync(filePath: string): boolean {
  return ruleFile(filePath) !== undefined || isItemsDirectory(filePath);
}

function readFileSync(filePath: string): string {
  const content = ruleFile(filePath);
  if (content === undefined) {
    throw new Error(`File is not bundled: ${filePath}`);
  }
  return content;
}

function readdirSync(filePath: string): Array<{ name: string; isFile(): boolean }> {
  if (!isItemsDirectory(filePath)) {
    throw new Error(`Directory is not bundled: ${filePath}`);
  }
  return itemSwfNames.map((name) => ({ name, isFile: () => true }));
}

export { existsSync, readdirSync, readFileSync };
export default { existsSync, readdirSync, readFileSync };
