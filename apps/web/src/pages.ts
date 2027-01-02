const KEY_ITERATIONS = 600_000;
const MIN_PASSWORD_LENGTH = 12;

/** Turns email + password into the login key inside the browser. Must match deriveAuthHash() in setPassword.cjs. */
const DERIVE_KEY_SCRIPT = `async function deriveKey(email, password) {
    var encoder = new TextEncoder();
    var material = await crypto.subtle.importKey("raw", encoder.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
    var bits = await crypto.subtle.deriveBits({
      name: "PBKDF2", hash: "SHA-256", iterations: ${KEY_ITERATIONS},
      salt: encoder.encode("mcity-web:" + email.trim().toLowerCase())
    }, material, 256);
    return Array.from(new Uint8Array(bits), function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
  }`;

const FORM_STYLE = `
  body { display: grid; place-items: center; }
  .panel { --width: 24rem; }
  label { display: block; font-weight: 700; margin-top: 1rem; }
  input { font: inherit; width: 100%; min-height: 44px; padding: .5rem .75rem; margin-top: .25rem; border: 1px solid #7f9bb3; border-radius: 6px; }
  form button { width: 100%; margin-top: 1.5rem; }
`;

const BASE_STYLE = `
  :root { color-scheme: light; --ink: #17324d; --muted: #55708a; --line: #c5d9e8; --accent: #1d6fb8; --danger: #b3261e; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; font: 16px/1.5 Arial, Helvetica, sans-serif; color: var(--ink);
    background: linear-gradient(#86d6ef, #e9f6fb 340px, #f4f1e9); }
  h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 .5rem; }
  h2 { font-size: 1.1rem; margin: 2rem 0 .5rem; }
  p { margin: 0 0 1rem; }
  a { color: var(--accent); }
  .panel { background: #fff; border-radius: 10px; padding: 1.75rem; margin: 0 auto; width: min(100% - 2rem, var(--width)); }
  button { font: inherit; font-weight: 700; min-height: 44px; padding: .5rem 1rem; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--accent); background: var(--accent); color: #fff; }
  button.quiet { background: #fff; color: var(--accent); }
  button:disabled { opacity: .55; cursor: default; }
  :focus-visible { outline: 3px solid #f2a900; outline-offset: 2px; }
  .message { min-height: 1.5rem; margin: 1rem 0 0; }
  .message.error { color: var(--danger); }
`;

function page(title: string, style: string, body: string): string {
  return `<!doctype html>
<html lang="ca">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style>${BASE_STYLE}${style}</style>
</head>
<body>${body}</body>
</html>`;
}

export function loginPage(configured: boolean): string {
  if (!configured) {
    return page("Millionaire City", "body { display: grid; place-items: center; } .panel { --width: 24rem; }", `
<main class="panel"><h1>Millionaire City</h1><p>Encara no s'ha definit cap contrasenya.</p><p><a href="/contrasenya">Prepara la contrasenya</a></p></main>`);
  }
  return page(
    "Entra · Millionaire City",
    FORM_STYLE,
    `
<main class="panel">
  <h1>Millionaire City</h1>
  <form id="login">
    <label for="email">Correu</label>
    <input id="email" type="email" autocomplete="username" required autofocus>
    <label for="password">Contrasenya</label>
    <input id="password" type="password" autocomplete="current-password" required>
    <button type="submit">Entra a la ciutat</button>
    <p class="message" id="message" role="status"></p>
  </form>
</main>
<script>
(function () {
  var form = document.getElementById("login");
  var message = document.getElementById("message");
  var button = form.querySelector("button");
  function show(text, isError) { message.textContent = text; message.className = "message" + (isError ? " error" : ""); }

  ${DERIVE_KEY_SCRIPT}
  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    button.disabled = true;
    show("Comprovant…", false);
    try {
      var key = await deriveKey(form.email.value, form.password.value);
      var response = await fetch("/login", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: key })
      });
      if (response.ok) { location.href = "/launcher"; return; }
      var result = await response.json().catch(function () { return {}; });
      if (response.status === 429) {
        show("Massa intents. Torna-ho a provar d'aquí a " + Math.ceil((result.retryAfter || 60) / 60) + " minuts.", true);
      } else if (response.status === 401) {
        show("El correu o la contrasenya no són correctes.", true);
      } else {
        show("El servidor no respon bé. Torna-ho a provar.", true);
      }
    } catch (error) {
      show("No s'ha pogut connectar. Comprova la connexió i torna-ho a provar.", true);
    }
    button.disabled = false;
  });
})();
</script>`
  );
}

/**
 * Prepares the two values that set the password, so that no terminal is needed.
 * Everything is computed in the browser: the page sends nothing and changes nothing by itself.
 */
export function passwordPage(): string {
  return page(
    "Prepara la contrasenya · Millionaire City",
    `${FORM_STYLE}
  body { padding: 2rem 0; }
  .panel { --width: 34rem; }
  #result { margin-top: 2rem; }
  #result li { margin-bottom: 1.25rem; }
  code { overflow-wrap: anywhere; }
`,
    `
<main class="panel">
  <h1>Prepara la contrasenya</h1>
  <p>El correu i la contrasenya no surten d'aquest navegador. Aquesta pàgina només calcula dos codis, que després enganxes a Cloudflare.</p>
  <form id="prepare">
    <label for="email">Correu</label>
    <input id="email" type="email" autocomplete="username" required>
    <label for="password">Contrasenya (mínim ${MIN_PASSWORD_LENGTH} caràcters)</label>
    <input id="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD_LENGTH}" required>
    <label for="repeated">Repeteix la contrasenya</label>
    <input id="repeated" type="password" autocomplete="new-password" required>
    <button type="submit">Calcula els codis</button>
    <p class="message" id="message" role="status"></p>
  </form>
  <section id="result" hidden>
    <h2>Enganxa'ls a Cloudflare</h2>
    <p>Obre el projecte millionaire-city-rebuilt i ves a Configuración, Variables y secretos (Settings, Variables and Secrets). Afegeix-ne dos de tipus Secret i prem Deploy (Implementar).</p>
    <ol>
      <li>Nom: <code>AUTH_HASH</code><br><button type="button" class="quiet" data-copy="AUTH_HASH">Copia el valor d'AUTH_HASH</button></li>
      <li>Nom: <code>SESSION_SECRET</code><br><button type="button" class="quiet" data-copy="SESSION_SECRET">Copia el valor de SESSION_SECRET</button></li>
    </ol>
    <p>No enviïs aquests codis a ningú. Quan acabis, <a href="/login">entra al joc</a>.</p>
  </section>
</main>
<script>
(function () {
  var form = document.getElementById("prepare");
  var message = document.getElementById("message");
  var result = document.getElementById("result");
  var button = form.querySelector("button");
  var values = {};
  function show(text, isError) { message.textContent = text; message.className = "message" + (isError ? " error" : ""); }
  function hex(bytes) { return Array.from(new Uint8Array(bytes), function (byte) { return byte.toString(16).padStart(2, "0"); }).join(""); }

  ${DERIVE_KEY_SCRIPT}

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    result.hidden = true;
    values = {};
    if (form.password.value !== form.repeated.value) { show("Les contrasenyes no coincideixen.", true); return; }
    button.disabled = true;
    show("Calculant…", false);
    try {
      var key = await deriveKey(form.email.value, form.password.value);
      values.AUTH_HASH = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
      values.SESSION_SECRET = hex(crypto.getRandomValues(new Uint8Array(32)));
      result.hidden = false;
      show("Codis preparats.", false);
    } catch (error) {
      show("No s'han pogut calcular. Prova-ho amb un altre navegador.", true);
    }
    button.disabled = false;
  });

  result.addEventListener("click", async function (event) {
    var name = event.target.getAttribute("data-copy");
    if (!name) { return; }
    try {
      await navigator.clipboard.writeText(values[name]);
      show("Copiat: " + name, false);
    } catch (error) {
      show("No s'ha pogut copiar. Dona permís al navegador i torna-ho a provar.", true);
    }
  });
})();
</script>`
  );
}

export function backupsPage(): string {
  return page(
    "Còpies de seguretat · Millionaire City",
    `
  body { padding: 2rem 0; }
  .panel { --width: 52rem; }
  .current { font-size: 1.1rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .5rem .75rem .5rem 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
  td.number, th.number { text-align: right; font-variant-numeric: tabular-nums; }
  td .actions { flex-wrap: nowrap; justify-content: flex-end; }
  .muted { color: var(--muted); }
`,
    `
<main class="panel">
  <p><a href="/launcher">Torna al joc</a></p>
  <h1>Còpies de seguretat</h1>
  <p class="current" id="current">Carregant la partida…</p>
  <div class="actions">
    <button id="download" type="button">Baixa la partida</button>
    <button id="create" type="button" class="quiet">Fes una còpia ara</button>
    <button id="import" type="button" class="quiet">Carrega una partida…</button>
    <input id="file" type="file" accept="application/json,.json" hidden>
  </div>
  <p class="message" id="message" role="status"></p>
  <h2>Còpies guardades</h2>
  <p class="muted">Cada dia que jugues se'n fa una automàticament. Es guarden les 30 diàries més recents i les 20 últimes de la resta.</p>
  <div class="scroll"><table>
    <thead><tr><th>Data</th><th>Motiu</th><th class="number">Diners</th><th class="number">Edificis</th><th></th></tr></thead>
    <tbody id="backups"></tbody>
  </table></div>
</main>
<script>
(function () {
  var REASONS = { daily: "Diària", manual: "Feta per tu", "before-import": "Abans de carregar una partida", "before-restore": "Abans de recuperar una còpia" };
  var message = document.getElementById("message");
  var file = document.getElementById("file");
  function byId(id) { return document.getElementById(id); }
  function number(value) { return Number(value || 0).toLocaleString("ca-ES"); }
  function show(text, isError) { message.textContent = text; message.className = "message" + (isError ? " error" : ""); }

  async function call(path, options) {
    var response = await fetch(path, options);
    if (response.status === 401) { location.href = "/login"; throw new Error("Cal tornar a entrar."); }
    var result = await response.json();
    if (!response.ok) { throw new Error(result.error || "No s'ha pogut completar."); }
    return result;
  }
  async function run(task, done) {
    try { await task(); await load(); show(done, false); } catch (error) { show(error.message, true); }
  }
  function cell(row, text, className) {
    var element = row.insertCell();
    element.textContent = text;
    if (className) { element.className = className; }
    return element;
  }

  async function load() {
    var result = await call("/web/backups");
    var current = result.current;
    byId("current").textContent = current.cityName + " · nivell " + current.level + " · " + number(current.money) + " $ · " + number(current.buildings) + " edificis";
    var body = byId("backups");
    body.replaceChildren();
    if (result.backups.length === 0) {
      cell(body.insertRow(), "Encara no hi ha cap còpia. La primera es farà quan obris el joc.", "muted").colSpan = 5;
    }
    result.backups.forEach(function (backup) {
      var row = body.insertRow();
      var date = new Date(backup.createdAt).toLocaleString("ca-ES", { dateStyle: "medium", timeStyle: "short" });
      cell(row, date);
      cell(row, REASONS[backup.reason] || "Automàtica");
      cell(row, number(backup.money), "number");
      cell(row, number(backup.buildings), "number");
      var actions = document.createElement("div");
      actions.className = "actions";
      var link = document.createElement("a");
      link.href = "/web/backups/download?id=" + backup.id;
      link.textContent = "Baixa";
      link.style.alignSelf = "center";
      var restore = document.createElement("button");
      restore.type = "button";
      restore.className = "quiet";
      restore.textContent = "Recupera";
      restore.setAttribute("aria-label", "Recupera la còpia del " + date);
      restore.addEventListener("click", function () {
        if (!confirm("Vols tornar a la còpia del " + date + "? La partida actual es guardarà com a còpia.")) { return; }
        run(function () {
          return call("/web/backups/restore", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: backup.id }) });
        }, "Còpia recuperada.");
      });
      actions.append(link, restore);
      row.insertCell().append(actions);
    });
  }

  byId("download").addEventListener("click", function () { location.href = "/web/backups/download"; });
  byId("create").addEventListener("click", function () {
    run(function () { return call("/web/backups", { method: "POST" }); }, "Còpia feta.");
  });
  byId("import").addEventListener("click", function () { file.click(); });
  file.addEventListener("change", async function () {
    var chosen = file.files[0];
    file.value = "";
    if (!chosen || !confirm("Vols substituir la partida actual per " + chosen.name + "? L'actual es guardarà com a còpia.")) { return; }
    var text = await chosen.text();
    run(function () { return call("/web/backups/import", { method: "POST", body: text }); }, "Partida carregada.");
  });
  load().catch(function (error) { show(error.message, true); });
})();
</script>`
  );
}

const LAUNCHER_HEAD = `
<meta name="robots" content="noindex, nofollow">
<style>
  /* The stock page imitates the old Facebook one. Here the game fills the window and lays itself out to fit;
     760x600 is the smallest size its toolbars were made for. These rules come before the stock ones, hence !important. */
  html, body { height: 100% !important; margin: 0 !important; background: #fff !important; }
  #wcrm_cbar, #tab-bar, #wcrm_footer, #footer, #page > #local_profile_settings { display: none !important; }
  #page, #gameEmbed, #game_frame, object, ruffle-object {
    display: block !important; width: 100% !important; height: 100% !important; min-width: 760px !important; min-height: 600px !important;
    margin: 0 !important; padding: 0 !important; background: none !important; box-shadow: none !important; }
  #web_menu { position: fixed; top: 10px; right: 10px; z-index: 1000; color: #17324d; font: 15px/1.4 Arial, Helvetica, sans-serif; }
  #web_menu summary { display: grid; place-items: center; width: 36px; height: 36px; margin-left: auto; border-radius: 8px; background: rgba(255, 255, 255, .75); cursor: pointer; list-style: none; }
  #web_menu summary::-webkit-details-marker { display: none; }
  #web_menu summary:hover, #web_menu[open] summary { background: #fff; }
  #web_menu nav { margin-top: 6px; padding: 6px 0; border-radius: 8px; background: #fff; box-shadow: 0 4px 14px rgba(0, 0, 0, .3); }
  #web_menu form { margin: 0; }
  #web_menu nav a, #web_menu nav button { display: block; box-sizing: border-box; width: 100%; min-height: 44px; margin: 0; padding: 11px 18px; border: 0; background: none; color: inherit; font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
  #web_menu nav a:hover, #web_menu nav button:hover { background: #e6f1f9; }
  #web_menu :focus-visible { outline: 3px solid #f2a900; outline-offset: -3px; }
  /* In a narrow window the corner is where the game shows the money and the close button of its shop. */
  @media (max-width: 860px) { #web_menu { top: 112px; } }
  #web_city { margin: auto !important; width: min(100% - 2rem, 48rem); padding: 1.25rem; border: 0; border-radius: 10px; color: #17324d; font: 15px/1.4 Arial, Helvetica, sans-serif; text-align: left; }
  #web_city::backdrop { background: rgba(23, 50, 77, .5); }
  #web_city header { display: flex; justify-content: space-between; align-items: center; }
  #web_city h1 { margin: 0; color: inherit; font-size: 1.2rem; }
  #web_city header button { min-height: 44px; padding: .5rem 1rem; border: 1px solid #1d6fb8; border-radius: 6px; background: #fff; color: #1d6fb8; font: inherit; font-weight: 700; cursor: pointer; }
  #web_city summary { display: none; }
  #web_notice { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: rgba(23, 50, 77, .75); }
  #web_notice[hidden] { display: none; }
  #web_notice div { width: min(100% - 2rem, 26rem); padding: 1.5rem; border-radius: 10px; background: #fff; color: #17324d; font: 16px/1.5 Arial, Helvetica, sans-serif; }
  #web_notice p { margin: 0 0 1rem; font-size: 16px; line-height: 1.5; }
  #web_notice button { font: inherit; font-weight: 700; min-height: 44px; padding: .5rem 1rem; border: 0; border-radius: 6px; background: #1d6fb8; color: #fff; cursor: pointer; }
</style>
<script>
  // The game client ignores failed saves, so the page watches them and stops play before progress is lost.
  (function () {
    var originalFetch = window.fetch;
    var stopped = false;
    function stop(text) {
      if (stopped) { return; }
      stopped = true;
      document.getElementById("web_notice_text").textContent = text;
      document.getElementById("web_notice").hidden = false;
      document.getElementById("web_notice_reload").focus();
    }
    window.fetch = function (input, init) {
      var url = new URL(typeof input === "string" ? input : input.url || String(input), location.href);
      var request = originalFetch.apply(window, arguments);
      if (!/^\\/p\\/[^/]+\\/Game$/.test(url.pathname)) { return request; }
      return request.then(function (response) {
        if (response.status === 409) {
          stop("Has obert el joc en una altra pestanya o en un altre ordinador. Recarrega per continuar jugant aquí.");
        } else if (response.status === 401) {
          stop("La sessió ha caducat. Recarrega per tornar a entrar.");
        } else if (!response.ok) {
          stop("L'última acció no s'ha desat. Recarrega per continuar des de l'últim punt desat.");
        }
        return response;
      }, function (error) {
        stop("S'ha perdut la connexió i l'última acció no s'ha desat. Quan tornis a tenir internet, recarrega.");
        throw error;
      });
    };
    window.RufflePlayer = window.RufflePlayer || {};
    window.RufflePlayer.config = {
      autoplay: "on", unmuteOverlay: "hidden", letterbox: "on", logLevel: "error", allowScriptAccess: true, maxExecutionDuration: 60,
      urlRewriteRules: [[/^https?:\\/\\/(?:graph|api)\\.facebook\\.com/, location.origin + "/fb"]]
    };
  })();
  // Browsers put hidden tabs to sleep or unload them to save memory. Holding a lock prevents the first and sound prevents
  // both, so the page plays a tone nobody can hear while it is hidden. A tab limit forced by the browser still wins.
  (function () {
    var context;
    if (navigator.locks) { navigator.locks.request("mcity-awake", { mode: "shared" }, function () { return new Promise(function () {}); }); }
    function update() {
      if (context) { context[document.hidden ? "resume" : "suspend"]().catch(function () {}); }
    }
    // Browsers only allow sound after the first click or key press.
    function start() {
      if (context || !window.AudioContext) { return; }
      context = new AudioContext();
      var volume = context.createGain();
      var tone = context.createOscillator();
      volume.gain.value = 0.001; // -60 dB; Chromium takes anything under about -72 dB for silence.
      tone.frequency.value = 30;
      tone.connect(volume).connect(context.destination);
      tone.start();
      update();
    }
    document.addEventListener("pointerdown", start, true);
    document.addEventListener("keydown", start, true);
    document.addEventListener("visibilitychange", update);
  })();
</script>
<script src="/ruffle/ruffle.js"></script>`;

const LAUNCHER_BODY = `
<details id="web_menu">
  <summary aria-label="Menú" title="Menú"><svg width="18" height="14" aria-hidden="true"><path d="M0 1h18M0 7h18M0 13h18" stroke="currentColor" stroke-width="2"/></svg></summary>
  <nav>
    <a href="/copies">Còpies de seguretat</a>
    <button type="button" id="web_city_open">Nom i diners de la ciutat</button>
    <form method="post" action="/logout"><button type="submit">Tanca la sessió</button></form>
  </nav>
</details>
<dialog id="web_city" aria-labelledby="web_city_title">
  <header><h1 id="web_city_title">Nom i diners de la ciutat</h1><button type="button" id="web_city_close">Tanca</button></header>
</dialog>
<div id="web_notice" role="alertdialog" aria-modal="true" aria-labelledby="web_notice_text" hidden><div>
  <p id="web_notice_text"></p><button id="web_notice_reload" type="button" onclick="location.reload()">Recarrega</button>
</div></div>
<script>
  (function () {
    var menu = document.getElementById("web_menu");
    var city = document.getElementById("web_city");
    // Captured first, because the game keeps the clicks it receives.
    window.addEventListener("pointerdown", function (event) {
      if (!menu.contains(event.target)) { menu.open = false; }
    }, true);
    menu.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { menu.open = false; menu.querySelector("summary").focus(); }
    });
    document.getElementById("web_city_open").addEventListener("click", function () {
      // The stock page already has this panel, with its own buttons wired up.
      var panel = document.getElementById("local_profile_settings");
      panel.open = true;
      city.append(panel);
      menu.open = false;
      city.showModal();
      loadLocalResources();
      // Ruffle never delivers the game's "ready" call, and without it the stock page keeps these changes from the game.
      var game = getMovie("flash");
      if (game && typeof game.externalTaskResponse === "function") {
        FLASH_READY = true;
        sendDelayedTaskToFlash();
      }
    });
    document.getElementById("web_city_close").addEventListener("click", function () { city.close(); });
  })();
</script>`;

/** Adds Ruffle and the save watcher to the stock launcher page, and leaves only the game and a small menu on screen. */
export function addWebFeatures(launcherHtml: string): string {
  return launcherHtml
    .replace(/<head>/i, (tag) => tag + LAUNCHER_HEAD)
    .replace(/<body[^>]*>/i, (tag) => tag + LAUNCHER_BODY);
}
