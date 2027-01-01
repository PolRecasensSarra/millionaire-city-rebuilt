import { DurableObject } from "cloudflare:workers";
import { DEFAULT_LANG, DEFAULT_USER_EXT_ID, DEFAULT_USER_ID, SAVE_TAGS } from "@mcity/shared";
import { CommandService } from "../../server/src/commandHandlers.js";
import { handleGameRequest } from "../../server/src/gameRequest.js";
import { renderLauncherHtml } from "../../server/src/launcherHtml.js";
import {
  adjustLocalResources,
  applyLocalProfileUpdate,
  createLocalResourcesResponse,
  getLocalProfile,
  isVipClubEmailSubmitted,
  markVipClubEmailSubmitted
} from "../../server/src/localProfile.js";
import { loadCashToCoins, loadGoldPackageRewards, loadLevelXpThresholds } from "../../server/src/rules.js";
import { SETTINGS_PATH, RULES_ROOT, XP_TABLE_PATH } from "../../server/src/saveDefaults/paths.js";
import { SAVE_SCHEMA_SQL } from "../../server/src/schema.js";
import { PacketSaveRepository } from "./packetRepository";
import { addWebFeatures } from "./pages";
import { parseSaveFile, SAVE_FILE_FORMAT, SAVE_FILE_META_KEYS, summarizeUniverse, type SaveFile } from "./saveFile";
import { createSqlStorageDatabase } from "./sqlStorageDatabase";

const DAILY_BACKUP_REASON = "daily";
const DAILY_BACKUP_INTERVAL_MS = 20 * 60 * 60 * 1000;
const DAILY_BACKUPS_KEPT = 30;
const OTHER_BACKUPS_KEPT = 20;
const LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ACTIVE_PAGE_META_KEY = "web_active_page";
const WAITING_PAGES_META_KEY = "web_waiting_pages";
const WAITING_PAGES_KEPT = 10;
const PICTURE_VERSION_META_KEY = "web_picture_version";
const TRANSPARENT_GIF = Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64");

const goldPackageRewards = loadGoldPackageRewards(`${RULES_ROOT}/fbcredits.xml`);
const cashToCoins = loadCashToCoins(SETTINGS_PATH);
const levelXpThresholds = loadLevelXpThresholds(XP_TABLE_PATH);

/** Holds the one and only save. Requests reach it already authenticated by the Worker. */
export class GameSave extends DurableObject {
  private readonly repository: PacketSaveRepository;
  private readonly commands: CommandService;
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.sql.exec(SAVE_SCHEMA_SQL);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS web_backups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL,
        reason TEXT NOT NULL,
        summary TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS web_picture (id INTEGER PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS web_login_attempts (client TEXT PRIMARY KEY, attempts INTEGER NOT NULL, since INTEGER NOT NULL);
    `);
    this.repository = new PacketSaveRepository(
      createSqlStorageDatabase(ctx.storage, (reason) => this.createBackup(reason))
    );
    this.commands = new CommandService(this.repository);
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      const response = await this.route(request, url);
      this.repository.flush();
      return response;
    } catch (error) {
      this.repository.rollback();
      console.error(`[web] ${request.method} ${url.pathname} failed:`, error);
      return Response.json({ ok: false, error: error instanceof Error ? error.message : "Error" }, { status: 400 });
    }
  }

  private async route(request: Request, url: URL): Promise<Response> {
    const page = url.pathname.match(/^\/p\/([a-f0-9-]{36})(\/.*)$/);
    const path = (page?.[2] ?? url.pathname).replace(/(.)\/$/, "$1");
    const route = `${request.method} ${path}`;

    switch (route) {
      case "POST /Game":
        return this.game(request, page?.[1]);
      case "GET /launcher":
        return this.launcher(url);
      case "GET /local/profile":
        return Response.json(this.profile());
      case "POST /local/profile":
        return this.updateProfile(await readJson(request));
      case "GET /local/resources":
        return Response.json(createLocalResourcesResponse(this.repository, levelXpThresholds));
      case "POST /local/resources/adjust":
        return Response.json(
          adjustLocalResources(this.repository, levelXpThresholds, cashToCoins, await readJson(request))
        );
      case "GET /local/profile-picture":
      case `GET /fb/${DEFAULT_USER_EXT_ID}/picture`:
        return this.picture();
      case "GET /fb/method/users.getInfo":
        return Response.json(this.facebookUsers(url));
      case "GET /mcity/0.501/Datas/userData/checkSendMail.xml":
      case "GET /registration/register":
        markVipClubEmailSubmitted(this.repository);
        return xml("<response><status>0</status></response>");
      case "GET /mcity/0.501/Datas/userData/checkMail.html":
      case "GET /registration/isconfirmed":
        return new Response(isVipClubEmailSubmitted(this.repository) ? "1" : "0");
      case "GET /web/backups":
        return Response.json({ current: this.currentSummary(), backups: this.listBackups() });
      case "POST /web/backups":
        this.createBackup("manual");
        return Response.json({ ok: true });
      case "GET /web/backups/download":
        return this.download(url.searchParams.get("id"));
      case "POST /web/backups/restore":
        return this.restore(this.readBackup(Number((await readJson(request)).id)), "before-restore");
      case "POST /web/backups/import":
        return this.restore(await request.text(), "before-import");
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  /** Returns how many seconds the client has to wait before trying to log in again, or 0. */
  async loginDelay(client: string): Promise<number> {
    const row = this.sql
      .exec<{ attempts: number; since: number }>("SELECT attempts, since FROM web_login_attempts WHERE client = ?", client)
      .toArray()[0];
    if (!row || row.attempts < LOGIN_ATTEMPTS) {
      return 0;
    }
    return Math.max(0, Math.ceil((row.since + LOGIN_WINDOW_MS - Date.now()) / 1000));
  }

  async recordLogin(client: string, succeeded: boolean): Promise<void> {
    const now = Date.now();
    this.sql.exec("DELETE FROM web_login_attempts WHERE since < ?", now - LOGIN_WINDOW_MS);
    if (succeeded) {
      this.sql.exec("DELETE FROM web_login_attempts WHERE client = ?", client);
      return;
    }
    this.sql.exec(
      `INSERT INTO web_login_attempts (client, attempts, since) VALUES (?, 1, ?)
       ON CONFLICT(client) DO UPDATE SET attempts = attempts + 1`,
      client,
      now
    );
  }

  private async game(request: Request, pageId: string | undefined): Promise<Response> {
    const body = Object.fromEntries(new URLSearchParams(await request.text()));
    // Only the last opened page may play: an old tab would overwrite newer progress with its own figures.
    if (body.cmd === "login" && pageId) {
      this.activatePage(pageId);
    }
    if (!pageId || pageId !== this.repository.getMeta(ACTIVE_PAGE_META_KEY)) {
      return new Response("Another page is playing", { status: 409 });
    }

    if (body.cmd === "login") {
      this.repository.recheckSave();
      this.repository.flush();
      this.createDailyBackup();
    }

    return xml(
      this.repository.runPacket(this.commands, (commands) =>
        handleGameRequest({ repository: this.repository, commands, goldPackageRewards, cashToCoins }, body)
      )
    );
  }

  private waitingPages(): string[] {
    return (this.repository.getMeta(WAITING_PAGES_META_KEY) ?? "").split(",").filter(Boolean);
  }

  /** Each page can take over once, so a page that was replaced cannot come back by logging in again. */
  private activatePage(pageId: string): void {
    const waiting = this.waitingPages();
    if (waiting.includes(pageId)) {
      this.repository.setMeta(WAITING_PAGES_META_KEY, waiting.filter((id) => id !== pageId).join(","));
      this.repository.setMeta(ACTIVE_PAGE_META_KEY, pageId);
    }
  }

  private launcher(url: URL): Response {
    const pageId = crypto.randomUUID();
    // The page becomes the active one when its game logs in. Loading the HTML is not enough: the game
    // itself requests the launcher again while it starts.
    this.repository.setMeta(
      WAITING_PAGES_META_KEY,
      [...this.waitingPages(), pageId].slice(-WAITING_PAGES_KEPT).join(",")
    );
    const profile = this.profile();
    const html = renderLauncherHtml({
      appUrl: url.origin,
      assetsBaseUrl: `${url.origin}/mcity/0.501/Datas/`,
      serverBaseUrl: `${url.origin}/p/${pageId}`,
      userId: DEFAULT_USER_EXT_ID,
      oauthToken: "local-oauth-token",
      gameToken: "bootstrap-token",
      facebookAppId: "315455798286",
      lang: DEFAULT_LANG,
      debugMode: false,
      climateMode: url.searchParams.get("climate") === "1",
      oldItemDesigns: url.searchParams.get("oldItems") === "1",
      localUserName: profile.userName,
      localCityName: profile.cityName,
      localProfilePictureUrl: profile.profilePictureUrl
    });
    return new Response(addWebFeatures(html), { headers: { "content-type": "text/html; charset=utf-8" } });
  }

  private profile() {
    const { userName, cityName } = getLocalProfile(this.repository);
    return {
      ok: true,
      userName,
      cityName,
      hasProfilePicture: this.sql.exec("SELECT 1 FROM web_picture").toArray().length > 0,
      profilePictureUrl: `/local/profile-picture?v=${this.repository.getMeta(PICTURE_VERSION_META_KEY) ?? "default"}`
    };
  }

  private updateProfile(payload: Record<string, unknown>): Response {
    const update = applyLocalProfileUpdate(this.repository, payload);
    if (update.clearPicture || update.picture) {
      this.sql.exec("DELETE FROM web_picture");
      this.repository.setMeta(PICTURE_VERSION_META_KEY, String(Date.now()));
    }
    if (update.picture) {
      if (update.picture.bytes.length > 1_500_000) {
        throw new Error("La imatge és massa gran.");
      }
      const bytes = Uint8Array.from(update.picture.bytes).buffer;
      this.sql.exec("INSERT INTO web_picture (id, mime, bytes) VALUES (1, ?, ?)", update.picture.mimeType, bytes);
    }
    return Response.json(this.profile());
  }

  private picture(): Response {
    const row = this.sql.exec<{ mime: string; bytes: ArrayBuffer }>("SELECT mime, bytes FROM web_picture").toArray()[0];
    return new Response(row?.bytes ?? TRANSPARENT_GIF, {
      headers: { "content-type": row?.mime ?? "image/gif", "cache-control": "no-store" }
    });
  }

  private facebookUsers(url: URL) {
    const ids = (url.searchParams.get("uids") ?? "").split(",").map((uid) => uid.trim()).filter(Boolean);
    return ids.map((uid, index) => ({
      uid,
      first_name: uid === DEFAULT_USER_EXT_ID ? getLocalProfile(this.repository).userName : `Friend ${index + 1}`,
      last_name: "",
      pic_square: `https://graph.facebook.com/${uid}/picture`,
      locale: DEFAULT_LANG
    }));
  }

  private currentSummary() {
    this.repository.ensureDefaultUser();
    const row = this.sql
      .exec<{ json: string }>(
        "SELECT json FROM save_documents WHERE user_id = ? AND tag = ?",
        DEFAULT_USER_ID,
        SAVE_TAGS.universe
      )
      .one();
    return { ...summarizeUniverse(row.json), level: createLocalResourcesResponse(this.repository, levelXpThresholds).level };
  }

  private exportSave(): SaveFile {
    this.repository.flush();
    const documents = this.sql
      .exec<{ tag: string; json: string }>("SELECT tag, json FROM save_documents WHERE user_id = ?", DEFAULT_USER_ID)
      .toArray();
    const meta = SAVE_FILE_META_KEYS.flatMap((key) => {
      const value = this.repository.getMeta(key);
      return value === undefined ? [] : [[key, value]];
    });
    const user = this.sql.exec<{ name: string }>("SELECT name FROM users WHERE id = ?", DEFAULT_USER_ID).toArray()[0];
    return {
      format: SAVE_FILE_FORMAT,
      version: 1,
      createdAt: new Date().toISOString(),
      userName: user?.name ?? "Mayor",
      meta: Object.fromEntries(meta),
      documents: Object.fromEntries(documents.map(({ tag, json }) => [tag, json]))
    };
  }

  private createBackup(reason: string): string {
    const save = this.exportSave();
    let summary = "{}";
    try {
      summary = JSON.stringify(summarizeUniverse(save.documents[SAVE_TAGS.universe]));
    } catch {
      // A damaged save is still worth keeping; it just has no headline figures.
    }
    this.sql.exec(
      "INSERT INTO web_backups (created_at, reason, summary, data) VALUES (?, ?, ?, ?)",
      Date.now(),
      reason,
      summary,
      JSON.stringify(save)
    );
    this.pruneBackups("reason = ?", DAILY_BACKUPS_KEPT);
    this.pruneBackups("reason <> ?", OTHER_BACKUPS_KEPT);
    return `web backup (${reason})`;
  }

  private pruneBackups(condition: string, kept: number): void {
    this.sql.exec(
      `DELETE FROM web_backups WHERE ${condition}
         AND id NOT IN (SELECT id FROM web_backups WHERE ${condition} ORDER BY id DESC LIMIT ?)`,
      DAILY_BACKUP_REASON,
      DAILY_BACKUP_REASON,
      kept
    );
  }

  private createDailyBackup(): void {
    const last = this.sql
      .exec<{ at: number | null }>("SELECT MAX(created_at) AS at FROM web_backups WHERE reason = ?", DAILY_BACKUP_REASON)
      .one().at;
    if (Date.now() - (last ?? 0) >= DAILY_BACKUP_INTERVAL_MS) {
      this.createBackup(DAILY_BACKUP_REASON);
    }
  }

  private listBackups() {
    return this.sql
      .exec<{ id: number; created_at: number; reason: string; summary: string }>(
        "SELECT id, created_at, reason, summary FROM web_backups ORDER BY id DESC"
      )
      .toArray()
      .map((row) => ({ id: row.id, createdAt: row.created_at, reason: row.reason, ...JSON.parse(row.summary) }));
  }

  private readBackup(id: number): string {
    const row = this.sql.exec<{ data: string }>("SELECT data FROM web_backups WHERE id = ?", id).toArray()[0];
    if (!row) {
      throw new Error("Aquesta còpia ja no existeix.");
    }
    return row.data;
  }

  private download(id: string | null): Response {
    this.repository.ensureDefaultUser();
    const data = id ? this.readBackup(Number(id)) : JSON.stringify(this.exportSave());
    const date = (JSON.parse(data) as SaveFile).createdAt.slice(0, 16).replace(/[:T]/g, "-");
    return new Response(data, {
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="millionaire-city-${date}.json"`
      }
    });
  }

  private restore(text: string, backupReason: string): Response {
    const save = parseSaveFile(text);
    const expected = summarizeUniverse(save.documents[SAVE_TAGS.universe]);
    this.repository.ensureDefaultUser();
    this.repository.flush();

    try {
      this.ctx.storage.transactionSync(() => {
        this.createBackup(backupReason);
        this.sql.exec("DELETE FROM save_documents WHERE user_id = ?", DEFAULT_USER_ID);
        for (const [tag, json] of Object.entries(save.documents)) {
          this.sql.exec(
            "INSERT INTO save_documents (user_id, tag, json, updated_at) VALUES (?, ?, ?, ?)",
            DEFAULT_USER_ID,
            tag,
            json,
            new Date().toISOString()
          );
        }
        for (const [key, value] of Object.entries(save.meta)) {
          this.repository.setMeta(key, value);
        }
        this.sql.exec("UPDATE users SET name = ? WHERE id = ?", save.userName, DEFAULT_USER_ID);
        // Any open game still shows the previous city and must not write over this one.
        this.repository.deleteMeta(ACTIVE_PAGE_META_KEY);
        this.repository.deleteMeta(WAITING_PAGES_META_KEY);

        this.repository.rollback();
        this.repository.recheckSave();
        this.repository.flush();
        const actual = this.currentSummary();
        if (actual.money !== expected.money || actual.xp !== expected.xp || actual.buildings !== expected.buildings) {
          throw new Error("La partida no ha passat la comprovació. No s'ha canviat res.");
        }
      });
    } catch (error) {
      this.repository.rollback();
      this.repository.recheckSave();
      throw error;
    }
    return Response.json({ ok: true, current: this.currentSummary() });
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const value = (await request.json()) as unknown;
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function xml(body: string): Response {
  return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } });
}
