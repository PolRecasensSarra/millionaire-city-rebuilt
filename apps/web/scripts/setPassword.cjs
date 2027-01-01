// Asks for the email and password of the web edition and stores only values derived from them.
//   npm run password -w @mcity/web              local test server (.dev.vars)
//   npm run password -w @mcity/web -- --remote  published site (Cloudflare secrets)
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawnSync } = require("node:child_process");

const webRoot = path.resolve(__dirname, "..");
const remote = process.argv.includes("--remote");
const MIN_PASSWORD_LENGTH = 12;

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    if (hidden) rl._writeToOutput = () => {};
  });
}

/** Must match deriveKey() in the login page. */
function deriveAuthHash(email, password) {
  const key = crypto
    .pbkdf2Sync(password.normalize("NFC"), `mcity-web:${email.trim().toLowerCase()}`, 600_000, 32, "sha256")
    .toString("hex");
  return crypto.createHash("sha256").update(key).digest("hex");
}

async function main() {
  const email = await ask("Correu: ", false);
  const password = await ask(`Contrasenya (mínim ${MIN_PASSWORD_LENGTH} caràcters, no es veu mentre l'escrius): `, true);
  const repeated = await ask("Repeteix la contrasenya: ", true);
  if (!/^\S+@\S+$/.test(email.trim())) throw new Error("El correu no és vàlid.");
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`La contrasenya ha de tenir almenys ${MIN_PASSWORD_LENGTH} caràcters.`);
  if (password !== repeated) throw new Error("Les contrasenyes no coincideixen.");

  const secrets = {
    AUTH_HASH: deriveAuthHash(email, password),
    SESSION_SECRET: crypto.randomBytes(32).toString("hex")
  };
  if (!remote) {
    fs.writeFileSync(
      path.join(webRoot, ".dev.vars"),
      Object.entries(secrets).map(([key, value]) => `${key}=${value}\n`).join("")
    );
    console.log("Contrasenya desada per al servidor de prova.");
    return;
  }

  const wrangler = path.join(path.dirname(require.resolve("wrangler/package.json")), "bin/wrangler.js");
  const result = spawnSync(process.execPath, [wrangler, "secret", "bulk"], {
    cwd: webRoot,
    input: JSON.stringify(secrets),
    stdio: ["pipe", "inherit", "inherit"]
  });
  if (result.status !== 0) throw new Error("No s'ha pogut desar la contrasenya a Cloudflare.");
  console.log("Contrasenya desada a la web. Les sessions obertes s'han tancat.");
}

module.exports = { deriveAuthHash };
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
