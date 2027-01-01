import { DEFAULT_USER_ID, SAVE_TAGS } from "@mcity/shared";
import type { JsonObject, PacketCommand } from "@mcity/shared/dist/types.js";
import type { CommandService } from "../../server/src/commandHandlers.js";
import type { SessionRow, UserRow } from "../../server/src/database.js";
import { SaveRepository } from "../../server/src/repository.js";
import { normalizeCompletedTutorialUniverse } from "../../server/src/saveDefaults.js";
import type { SaveDatabase } from "../../server/src/schema.js";

interface CachedDocument {
  /** Serialized form; undefined while `live` holds newer changes. */
  json?: string;
  live?: JsonObject;
}

// Handlers that read the city once, change it and store it. They can share one parsed copy.
const SHARED_COPY_COMMANDS = new Set([
  "update_profile",
  "update_money",
  "update_map",
  "update_plots",
  "update_missions",
  "update_pollmanager"
]);

/**
 * SaveRepository that keeps the player's documents in memory and writes each one at most once per packet.
 *
 * The stock repository parses and rewrites the whole city for every command, which is too much CPU for the
 * free Cloudflare plan. Nothing reaches the database until `flush()`, so a packet can always be rolled back.
 */
export class PacketSaveRepository extends SaveRepository {
  private readonly documents = new Map<string, CachedDocument>();
  private readonly dirtyDocuments = new Set<string>();
  private session: SessionRow | undefined;
  private sessionDirty = false;
  private user: UserRow | undefined;
  private shareCopies = false;
  private readonly handedOut = new Set<string>();

  constructor(database: SaveDatabase) {
    super(database);
  }

  override ensureDefaultUser(): UserRow {
    if (!this.user) {
      this.flush();
      this.documents.clear();
      this.user = super.ensureDefaultUser();
    }
    return this.user;
  }

  /** Forces the save checks to run again, as the local server does on every request. */
  recheckSave(): void {
    this.user = undefined;
    this.ensureDefaultUser();
  }

  override updateDefaultUserName(name: string): UserRow {
    this.user = super.updateDefaultUserName(name);
    return this.user;
  }

  override seedFreshSave(userId: number, userExtId: string): void {
    super.seedFreshSave(userId, userExtId);
    if (userId === DEFAULT_USER_ID) {
      this.documents.clear();
      this.dirtyDocuments.clear();
    }
  }

  override getSession(userId: number): SessionRow | undefined {
    if (userId !== DEFAULT_USER_ID) {
      return super.getSession(userId);
    }
    this.session ??= super.getSession(userId);
    return this.session;
  }

  override setSession(userId: number, token: string, sync: number): void {
    if (userId !== DEFAULT_USER_ID) {
      super.setSession(userId, token, sync);
      return;
    }
    const now = new Date().toISOString();
    this.session = { user_id: userId, token, sync, created_at: this.session?.created_at ?? now, updated_at: now };
    this.sessionDirty = true;
  }

  override getDocument<T extends JsonObject>(userId: number, tag: string): T {
    return this.getOptionalDocument<T>(userId, tag) ?? super.getDocument<T>(userId, tag);
  }

  override getOptionalDocument<T extends JsonObject>(userId: number, tag: string): T | undefined {
    if (userId !== DEFAULT_USER_ID) {
      return super.getOptionalDocument<T>(userId, tag);
    }

    let entry = this.documents.get(tag);
    if (!entry) {
      const row = this.database.db
        .prepare("SELECT json FROM save_documents WHERE user_id = ? AND tag = ?")
        .get(userId, tag) as { json: string } | undefined;
      if (!row) {
        return undefined;
      }
      entry = { json: row.json };
      this.documents.set(tag, entry);
    }

    if (this.shareCopies) {
      entry.live ??= JSON.parse(entry.json as string) as JsonObject;
      this.handedOut.add(tag);
      return entry.live as T;
    }
    return JSON.parse(this.serialize(entry)) as T;
  }

  override setDocument(userId: number, tag: string, document: JsonObject): void {
    if (userId !== DEFAULT_USER_ID) {
      super.setDocument(userId, tag, document);
      return;
    }
    this.handedOut.delete(tag);
    this.dirtyDocuments.add(tag);
    this.documents.set(tag, this.shareCopies ? { live: document } : { json: JSON.stringify(document) });
  }

  /**
   * Runs one packet against the cached save and commits it.
   *
   * If a handler throws, or changes a shared copy without storing it, the packet is rolled back and replayed
   * with a private copy per command, which is exactly what the local server does.
   */
  runPacket(commands: CommandService, run: (commands: Pick<CommandService, "handleCommand">) => string): string {
    this.ensureDefaultUser();
    this.normalizeCity();
    this.flush();

    let replay = false;
    const shared = run({
      handleCommand: (userId: number, command: PacketCommand) => {
        if (replay) {
          return [];
        }
        const payload = command._dat as Record<string, unknown> | undefined;
        this.shareCopies = SHARED_COPY_COMMANDS.has(command._cmd) && payload?.xml == null;
        try {
          return commands.handleCommand(userId, command);
        } catch {
          replay = true;
          return [];
        } finally {
          this.shareCopies = false;
          replay ||= this.handedOut.size > 0;
          this.handedOut.clear();
        }
      }
    });

    if (!replay) {
      this.flush();
      return shared;
    }

    this.rollback();
    const response = run(commands);
    this.flush();
    return response;
  }

  /** The save checks the local server makes on every request, reusing the parsed city for the commands. */
  private normalizeCity(): void {
    this.shareCopies = true;
    const universe = this.getDocument<JsonObject>(DEFAULT_USER_ID, SAVE_TAGS.universe);
    this.handedOut.clear();
    const sections = Array.isArray(universe.universe) ? (universe.universe as JsonObject[]) : [];
    const profile = sections.find((entry) => Array.isArray(entry?.Profile));
    if (String(profile?.tutorialEnd ?? "0") !== "1") {
      this.shareCopies = false;
      this.rollback();
      this.recheckSave();
      return;
    }
    if (normalizeCompletedTutorialUniverse(universe)) {
      this.setDocument(DEFAULT_USER_ID, SAVE_TAGS.universe, universe);
    }
    this.shareCopies = false;
  }

  /** Forgets every change that has not been written yet. */
  rollback(): void {
    this.documents.clear();
    this.dirtyDocuments.clear();
    this.handedOut.clear();
    this.session = undefined;
    this.sessionDirty = false;
  }

  flush(): void {
    if (this.dirtyDocuments.size === 0 && !this.sessionDirty) {
      return;
    }
    this.database.db.transaction(() => {
      for (const tag of this.dirtyDocuments) {
        this.database.db
          .prepare("INSERT OR REPLACE INTO save_documents (user_id, tag, json, updated_at) VALUES (?, ?, ?, ?)")
          .run(DEFAULT_USER_ID, tag, this.serialize(this.documents.get(tag) as CachedDocument), new Date().toISOString());
      }
      if (this.sessionDirty && this.session) {
        super.setSession(DEFAULT_USER_ID, this.session.token, this.session.sync);
      }
    })();
    this.dirtyDocuments.clear();
    this.sessionDirty = false;
  }

  private serialize(entry: CachedDocument): string {
    entry.json ??= JSON.stringify(entry.live);
    return entry.json;
  }
}
