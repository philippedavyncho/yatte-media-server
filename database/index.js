import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const migrationDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export class DownloadStore {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.upsert = this.db.prepare(`
      INSERT INTO downloads (gid, source_type, name, status, total_bytes, completed_bytes,
        download_speed, error_code, error_message, directory, files_json, created_at, updated_at)
      VALUES ($gid, $sourceType, $name, $status, $totalBytes, $completedBytes, $downloadSpeed,
        $errorCode, $errorMessage, $directory, $filesJson, $now, $now)
      ON CONFLICT(gid) DO UPDATE SET name=excluded.name, status=excluded.status,
        total_bytes=excluded.total_bytes, completed_bytes=excluded.completed_bytes,
        download_speed=excluded.download_speed, error_code=excluded.error_code,
        error_message=excluded.error_message, directory=excluded.directory,
        files_json=excluded.files_json, updated_at=excluded.updated_at
    `);
  }

  migrate() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT`);
    const applied = this.db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name);
    const files = fs.readdirSync(migrationDir).filter((name) => /^\d+.*\.sql$/.test(name)).sort();
    for (const name of files) {
      if (applied.includes(name)) continue;
      const sql = fs.readFileSync(path.join(migrationDir, name), 'utf8');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(sql);
        this.db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  saveTask(task, sourceType = 'magnet') {
    const totalBytes = Number(task.totalLength || 0);
    const completedBytes = Number(task.completedLength || 0);
    const now = new Date().toISOString();
    this.upsert.run({
      gid: task.gid,
      sourceType,
      name: task.bittorrent?.info?.name || task.files?.[0]?.path?.split(/[\\/]/).at(-1) || 'Torrent sans nom',
      status: task.status || 'unknown',
      totalBytes: Number.isSafeInteger(totalBytes) ? totalBytes : 0,
      completedBytes: Number.isSafeInteger(completedBytes) ? completedBytes : 0,
      downloadSpeed: Number(task.downloadSpeed || 0),
      errorCode: task.errorCode && task.errorCode !== '0' ? String(task.errorCode) : null,
      errorMessage: task.errorMessage || null,
      directory: task.dir || null,
      filesJson: JSON.stringify(task.files || []),
      now,
    });
  }

  getTask(gid) {
    const row = this.db.prepare('SELECT * FROM downloads WHERE gid = ?').get(gid);
    return row ? { ...row, files: JSON.parse(row.files_json) } : null;
  }

  listTasks() {
    return this.db.prepare('SELECT * FROM downloads ORDER BY created_at DESC').all()
      .map((row) => ({ ...row, files: JSON.parse(row.files_json) }));
  }

  getReservedBytes() {
    return Number(this.db.prepare("SELECT COALESCE(SUM(total_bytes), 0) AS total FROM downloads WHERE status NOT IN ('error', 'removed')").get().total);
  }

  removeTask(gid) { this.db.prepare('DELETE FROM downloads WHERE gid = ?').run(gid); }
  close() { this.db.close(); }
}
