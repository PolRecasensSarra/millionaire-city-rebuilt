// Turns a local save database into a file the web edition can load.
//   npm run export-save -w @mcity/web -- <path to mcity.sqlite> [output.json]
// Without arguments it looks for the games on this computer and asks which one to export.
// The original is never opened: the script works on a temporary copy of it.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");

// The double-click version runs outside the repository and borrows the modules of the portable game.
const moduleRoot = process.env.MCITY_MODULE_ROOT;
const Database = (moduleRoot ? createRequire(path.join(moduleRoot, "package.json")) : require)("better-sqlite3");

const SAVE_SUFFIXES = ["", "-wal", "-shm"];
const META_KEYS = ["save_schema_version", "game_config_defaults_version"];
const SEARCH_DEPTH = 4;
const SKIPPED_FOLDERS = /^(windows|programdata|appdata|node_modules|\$.*|\..*|_web-prova|system volume information)$/i;

function describeFiles(source) {
  return SAVE_SUFFIXES.map((suffix) => {
    const stat = fs.statSync(source + suffix, { throwIfNoEntry: false });
    return stat ? `${stat.size}:${stat.mtimeMs}` : "-";
  }).join("|");
}

/** Reads a save through a temporary copy. Throws if the game is writing to it or if it is damaged. */
function readSave(source) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mcity-export-"));
  try {
    const copyPath = path.join(tempRoot, "save.sqlite");
    const before = describeFiles(source);
    for (const suffix of SAVE_SUFFIXES) {
      if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, copyPath + suffix);
    }
    if (describeFiles(source) !== before) {
      throw new Error("La partida s'està desant ara mateix. Tanca el joc i torna-ho a provar.");
    }

    const db = new Database(copyPath);
    try {
      if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("La partida està malmesa.");
      const user = db.prepare("SELECT id, name FROM users ORDER BY id LIMIT 1").get();
      if (!user) throw new Error("La partida és buida.");
      const documents = db.prepare("SELECT tag, json FROM save_documents WHERE user_id = ?").all(user.id);
      const meta = db.prepare("SELECT key, value FROM meta").all().filter(({ key }) => META_KEYS.includes(key));
      return {
        format: "mcity-save",
        version: 1,
        createdAt: new Date().toISOString(),
        userName: user.name,
        meta: Object.fromEntries(meta.map(({ key, value }) => [key, value])),
        documents: Object.fromEntries(documents.map(({ tag, json }) => [tag, json]))
      };
    } catch (error) {
      throw /^SQLITE_(CORRUPT|NOTADB)/.test(error.code ?? "") ? new Error("La partida està malmesa.") : error;
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function summarize(save) {
  const sections = JSON.parse(save.documents.universe).universe;
  const profile = sections.find((entry) => entry.Profile);
  const world = sections.find((entry) => entry.World).World;
  const company = world.find((entry) => entry.Company && String(entry.whose ?? "0") === "0");
  const number = (value) => Number(value ?? 0).toLocaleString("ca-ES");
  return `${profile.cityname} · ${number(profile.DCCoins)} $ · ${number(profile.DCCash)} d'or · ${company.Company.length} edificis`;
}

function writeSave(save, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(save));
}

function defaultOutput(directory) {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  return path.join(directory, `millionaire-city-${local.slice(0, 19).replace(/[:T]/g, "-")}.json`);
}

function findSaves() {
  const roots = process.env.MCITY_SEARCH_ROOT
    ? [process.env.MCITY_SEARCH_ROOT]
    : [os.homedir(), ..."CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => `${letter}:\\`)];
  const found = new Set();
  const visit = (directory, depth) => {
    for (const relative of ["resources/app/generated/data/mcity.sqlite", "generated/data/mcity.sqlite"]) {
      const candidate = path.join(directory, relative);
      if (fs.existsSync(candidate)) found.add(path.normalize(candidate));
    }
    if (depth === 0) return;
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return; // Folders this user cannot read cannot hold their game either.
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !SKIPPED_FOLDERS.test(entry.name)) visit(path.join(directory, entry.name), depth - 1);
    }
  };
  roots.filter((root) => fs.existsSync(root)).forEach((root) => visit(root, SEARCH_DEPTH));
  return [...found];
}

function lastSaved(source) {
  return Math.max(
    ...["", "-wal"].map((suffix) => fs.statSync(source + suffix, { throwIfNoEntry: false })?.mtimeMs ?? 0)
  );
}

function isGameRunning() {
  try {
    const image = "Millionaire City Rebuilt.exe";
    return execFileSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/NH", "/FO", "CSV"], { encoding: "utf8" }).includes(image);
  } catch {
    return false;
  }
}

/** Accepts what people paste or drag: the save, the game folder or the data folder, with or without quotes. */
function locateSave(input) {
  const target = input.trim().replace(/^"|"$/g, "");
  return [
    target,
    path.join(target, "mcity.sqlite"),
    path.join(target, "resources/app/generated/data/mcity.sqlite"),
    path.join(target, "generated/data/mcity.sqlite")
  ].find((candidate) => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

async function exportInteractively() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (question) => {
    process.stdout.write(question);
    const { value, done } = await lines.next();
    if (done) throw new Error("No s'ha triat cap partida.");
    return value.trim();
  };
  try {
    while (isGameRunning()) await ask("El joc està obert. Tanca'l i prem Intro per continuar. ");

    console.log("\nBuscant partides en aquest ordinador...\n");
    const options = findSaves()
      .map((source) => {
        try {
          const save = readSave(source);
          return { source, savedAt: lastSaved(source), save, text: summarize(save) };
        } catch (error) {
          return { source, savedAt: lastSaved(source), text: error.message };
        }
      })
      .sort((a, b) => b.savedAt - a.savedAt);
    options.forEach((option, index) => {
      const date = new Date(option.savedAt).toLocaleString("ca-ES", { dateStyle: "medium", timeStyle: "short" });
      console.log(`  ${index + 1}. ${option.text}\n     Desada: ${date}\n     ${option.source}\n`);
    });
    if (options.length === 0) console.log("No n'he trobat cap.\n");

    let save;
    while (!save) {
      const answer = await ask("Escriu el número de la partida (o arrossega aquí la carpeta del joc) i prem Intro: ");
      const option = /^\d+$/.test(answer) ? options[Number(answer) - 1] : undefined;
      const source = option?.source ?? (answer ? locateSave(answer) : undefined);
      if (!source) {
        console.log("No hi ha cap partida amb aquesta resposta.");
        continue;
      }
      try {
        save = readSave(source);
        console.log(`\n${summarize(save)}`);
      } catch (error) {
        save = undefined;
        console.log(error.message);
      }
    }
    const outputPath = defaultOutput(process.env.MCITY_EXPORT_DIR ?? path.join(__dirname, "../exports"));
    writeSave(save, outputPath);
    console.log(`\nFet. El fitxer per carregar a la web és:\n${outputPath}`);
  } finally {
    rl.close();
  }
}

async function main() {
  const baseDirectory = process.env.INIT_CWD ?? process.cwd();
  const [source, output] = process.argv.slice(2);
  if (!source) return exportInteractively();

  const sourcePath = path.resolve(baseDirectory, source);
  if (!fs.existsSync(sourcePath)) throw new Error(`No existeix: ${sourcePath}`);
  const outputPath = output ? path.resolve(baseDirectory, output) : defaultOutput(path.join(__dirname, "../exports"));
  writeSave(readSave(sourcePath), outputPath);
  console.log(`Partida exportada a ${outputPath}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
