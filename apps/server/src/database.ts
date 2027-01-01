import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { SAVE_SCHEMA_SQL } from "./schema.js";

export interface UserRow {
  id: number;
  ext_id: string;
  name: string;
  created_at: string;
}

export interface SessionRow {
  user_id: number;
  token: string;
  sync: number;
  created_at: string;
  updated_at: string;
}

export class MCityDatabase {
  readonly db: Database.Database;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.init();
  }

  private init(): void {
    this.db.exec(SAVE_SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  createBackup(reason: string): string {
    const backupDirectory = path.join(path.dirname(this.dbPath), "backups");
    fs.mkdirSync(backupDirectory, { recursive: true });

    const extension = path.extname(this.dbPath);
    const baseName = path.basename(this.dbPath, extension);
    const timestamp = new Date().toISOString().replace(/[^0-9]/g, "");
    const safeReason = reason.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "") || "backup";
    const backupStem = `${baseName}-${timestamp}-${safeReason}`;
    let backupPath = path.join(backupDirectory, `${backupStem}.sqlite`);
    let suffix = 1;
    while (fs.existsSync(backupPath)) {
      backupPath = path.join(backupDirectory, `${backupStem}-${suffix}.sqlite`);
      suffix += 1;
    }

    this.db.prepare("VACUUM INTO ?").run(backupPath);
    return backupPath;
  }
}
