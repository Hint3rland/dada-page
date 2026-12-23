import type { Connections, ProjectCloud } from "./connections.ts";
import { SOURCE_TEXT_MAX } from "./connections.ts";
import type { Store } from "./db.ts";
import type { Drive, DriveFile } from "./drive.ts";
import { safeName, type Exporter } from "./export.ts";
import type { InstallBackup } from "./install-backup.ts";
import type { Folder, Library } from "./library.ts";
import type { Mediatheque } from "./mediatheque.ts";
import type { Actor } from "./work-routes.ts";
import { tr } from "./lang/index.ts";

/**
 * What runs in the background for linked Drives:
 *
 *   - originals: a media filed in a project whose Drive takes the originals goes up to
 *     "Dada Page/<Projet>/Médias" once its previews are made; the copy here then goes.
 *   - backups: each project with a nightly copy gets a .zip in "Dada Page/<Projet>/Sauvegardes"
 *     (the same .zip as Exporter > Tout le projet), once a day or when asked. The last 7 are kept.
 *   - sources: Drive files picked to be found from Dada are read again when they change.
 *
 * Everything acts for the person who linked the Drive, with their rights in the project.
 */

export const BACKUPS_KEPT = 7;
const DAY = 24 * 3600_000;
const LABEL = "Google Drive";

export interface CloudJobsDeps {
  store: Store;
  library: Library;
  connections: Connections;
  drive: Drive;
  mediatheque: Mediatheque;
  exporter: Exporter;
  /** The whole install's nightly backup (Réglages > Outils reliés, admins). */
  installBackup?: InstallBackup | null;
}

export class CloudJobs {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;
  private tries = new Map<string, number>();

  constructor(private readonly d: CloudJobsDeps) {
    // New media in a project whose Drive takes the originals: marked as they arrive.
    d.mediatheque.setOffload((workspaceId, folderId) => this.offloadTarget(workspaceId, folderId));
  }

  start(everyMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    const first = setTimeout(() => void this.tick(), 15_000);
    first.unref?.();
  }

  /** Someone asked for something now: run a round in a moment rather than within the minute. */
  soon(): void {
    const t = setTimeout(() => void this.tick(), 1000);
    t.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * One round at a time. Asked while one runs: one more follows it, shared by everyone who asked meanwhile,
   * so what was asked is done when this ends.
   */
  tick(now?: Date): Promise<void> {
    if (this.running) {
      this.next ??= this.running.then(() => {
        this.next = null;
        return this.tick(now);
      });
      return this.next;
    }
    this.running = this.round(now ?? new Date()).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Originals, then backups due, then changed sources. Never throws. */
  private async round(now: Date): Promise<void> {
    try {
      while (await this.offloadOne()) {
        /* next */
      }
      for (const c of this.d.connections.clouds()) {
        if (c.backup && (c.backup_asked || !c.last_backup_at || now.getTime() - Date.parse(c.last_backup_at) >= DAY - 10 * 60_000)) {
          if (!c.backup_asked && c.backup_error && c.last_backup_at && now.getTime() - Date.parse(c.last_backup_at) < DAY + 3600_000 * 6) continue;
          await this.backup(c).catch(() => undefined);
        }
      }
      await this.refreshSources(now);
      // Last: the install's backup can take a while (several GB).
      await this.d.installBackup?.tick(now.getTime()).catch((e) => console.error("[cloud] install backup:", e instanceof Error ? e.message : e));
    } catch (error) {
      console.error("[cloud]", error);
    }
  }

  // ---------- where things go ----------

  private offloadTarget(workspaceId: string, folderId: string | null): string | null {
    const projectId = this.d.library.projectIdOf(folderId);
    if (!projectId) return null;
    const c = this.d.connections.cloudOf(workspaceId, projectId);
    if (!c?.originals) return null;
    const cx = this.d.connections.get(c.connection_id);
    return cx && cx.status === "active" ? cx.id : null;
  }

  /** The project's folders on the Drive, made when missing. */
  async folders(c: ProjectCloud, project: Folder): Promise<{ folder: string; media: string; backups: string }> {
    const root = await this.d.drive.root(c.connection_id);
    const folder = await this.d.drive.folder(c.connection_id, safeName(project.name, "Projet"), root, c.folder_id);
    const media = await this.d.drive.folder(c.connection_id, "Médias", folder, c.folder_id === folder ? c.media_folder_id : null);
    const backups = await this.d.drive.folder(c.connection_id, "Sauvegardes", folder, c.folder_id === folder ? c.backup_folder_id : null);
    this.d.connections.setCloudFolders(c.workspace_id, c.project_id, { folder_id: folder, media_folder_id: media, backup_folder_id: backups });
    return { folder, media, backups };
  }

  // ---------- originals ----------

  /** Sends one original. False when nothing is waiting. */
  async offloadOne(): Promise<boolean> {
    const m = this.d.mediatheque.nextOffload();
    if (!m) return false;
    const fail = (error: string, giveUp = false) => {
      const n = (this.tries.get(m.id) ?? 0) + 1;
      this.tries.set(m.id, n);
      this.d.mediatheque.offloadFailed(m.id, error, giveUp || n >= 5);
      return !(giveUp || n >= 5) ? false : true;
    };
    const projectId = this.d.library.projectIdOf(m.folder_id);
    const project = projectId ? this.d.library.folder(projectId) : null;
    const cloud = projectId ? this.d.connections.cloudOf(m.workspace_id, projectId) : null;
    if (!project || !cloud || cloud.connection_id !== m.ext_conn) return fail(tr("Ce projet n'envoie plus ses originaux sur un Drive."), true);
    if (!m.path) return fail(tr("Le fichier n'est plus sur le serveur."), true);
    try {
      const f = await this.folders(cloud, project);
      const up = await this.d.drive.upload(cloud.connection_id, { name: m.name, mime: m.mime || "application/octet-stream", parentId: f.media, path: m.path });
      this.d.mediatheque.offloaded(m.id, { file_id: up.id, url: up.webViewLink ?? null, path: `Dada Page/${safeName(project.name, "Projet")}/Médias/${m.name}`, label: LABEL });
      this.tries.delete(m.id);
      return true;
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      // Stop this round: Google is down or the access is gone. The next round tries again.
      return false;
    }
  }

  // ---------- backups ----------

  /** A copy of the whole project, as the person who linked the Drive sees it. */
  async backup(c: ProjectCloud): Promise<{ name: string; url: string | null }> {
    const project = this.d.library.folder(c.project_id);
    const cx = this.d.connections.get(c.connection_id);
    const user = cx ? this.d.store.userById(cx.user_id) : null;
    const member = user ? this.d.store.membership(c.workspace_id, user.id) : null;
    try {
      if (!project || !cx || !user || !member || member.status !== "active") throw new Error(tr("La personne qui a relié ce Drive n'est plus dans l'équipe."));
      const actor: Actor = { user, workspaceId: c.workspace_id, role: member.role, agent: null };
      const f = await this.folders(c, project);
      const zip = await this.d.exporter.exportFolder(actor, project);
      const up = await this.d.drive.upload(c.connection_id, { name: zip.filename, mime: "application/zip", parentId: f.backups, body: new Uint8Array(zip.body as Buffer) });
      const old = (await this.d.drive.children(c.connection_id, f.backups))
        .filter((x) => x.name.endsWith(".zip"))
        .sort((x, y) => (y.modifiedTime ?? "").localeCompare(x.modifiedTime ?? ""))
        .slice(BACKUPS_KEPT);
      for (const x of old) await this.d.drive.remove(c.connection_id, x.id).catch(() => undefined);
      const done = { name: zip.filename, url: up.webViewLink ?? null };
      this.d.connections.backupDone(c.workspace_id, c.project_id, done);
      return done;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.d.connections.backupDone(c.workspace_id, c.project_id, { error: message });
      throw error;
    }
  }

  // ---------- sources: Drive files found from Dada ----------

  /** Reads picked Drive files and keeps their text. */
  async indexDrive(connectionId: string, fileIds: string[]): Promise<{ indexed: number; errors: string[] }> {
    let indexed = 0;
    const errors: string[] = [];
    for (const id of fileIds.slice(0, 200)) {
      try {
        const f = await this.d.drive.meta(connectionId, id);
        if (f.mimeType === "application/vnd.google-apps.folder") {
          // Picking a folder gives no access to what is inside it (drive.file): say so plainly.
          errors.push(tr`« ${f.name} » est un dossier : ouvrez-le et choisissez ses fichiers.`);
          continue;
        }
        await this.saveDriveFile(connectionId, f);
        indexed++;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return { indexed, errors };
  }

  private async saveDriveFile(connectionId: string, f: DriveFile): Promise<void> {
    const text = await this.d.drive.text(connectionId, f, SOURCE_TEXT_MAX).catch(() => "");
    this.d.connections.saveSource({
      connection_id: connectionId,
      kind: "drive",
      external_id: f.id,
      title: f.name,
      path: null,
      mime: f.mimeType,
      url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`,
      text,
      modified_at: f.modifiedTime ?? null,
    });
  }

  /** Files changed on the Drive are read again (a few per round). */
  async refreshSources(now = new Date(), per = 20): Promise<number> {
    const rows = this.d.connections.db
      .prepare(
        `SELECT s.id, s.connection_id, s.external_id, s.modified_at, s.indexed_at FROM sources s JOIN connections c ON c.id = s.connection_id
         WHERE s.kind = 'drive' AND c.deleted = 0 AND c.status = 'active' AND s.indexed_at < ? ORDER BY s.indexed_at LIMIT ?`,
      )
      .all(new Date(now.getTime() - 3600_000).toISOString(), per) as { id: string; connection_id: string; external_id: string; modified_at: string | null }[];
    let changed = 0;
    for (const r of rows) {
      try {
        const f = await this.d.drive.meta(r.connection_id, r.external_id);
        if (f.trashed) {
          this.d.connections.removeSource(r.connection_id, r.external_id);
          continue;
        }
        if (f.modifiedTime !== r.modified_at) {
          await this.saveDriveFile(r.connection_id, f);
          changed++;
        } else this.d.connections.db.prepare("UPDATE sources SET indexed_at = ? WHERE id = ?").run(now.toISOString(), r.id);
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404) this.d.connections.removeSource(r.connection_id, r.external_id);
        else break;
      }
    }
    return changed;
  }
}
