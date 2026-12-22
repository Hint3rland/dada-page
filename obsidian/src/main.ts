import { App, Notice, normalizePath, Plugin, PluginSettingTab, requestUrl, Setting, TFile, TFolder } from "obsidian";
import { call, DEFAULTS, EMPTY_STATE, summary, syncOnce, type HttpLike, type Settings, type State, type VaultLike } from "./sync.ts";

/** Dada Page for Obsidian. The work itself is in sync.ts. */
export default class DadaPagePlugin extends Plugin {
  settings: Settings = { ...DEFAULTS };
  state: State = { ...EMPTY_STATE, sent: {} };
  private status: HTMLElement | null = null;
  private running = false;
  private timer: number | null = null;

  async onload(): Promise<void> {
    const saved = ((await this.loadData()) ?? {}) as { settings?: Partial<Settings>; state?: State };
    this.settings = { ...DEFAULTS, ...saved.settings };
    this.state = { ...EMPTY_STATE, sent: {}, ...saved.state };
    this.status = this.addStatusBarItem();
    this.showStatus();
    this.addRibbonIcon("refresh-cw", "Synchroniser avec Dada Page", () => void this.sync(true));
    this.addCommand({ id: "sync", name: "Synchroniser maintenant", callback: () => void this.sync(true) });
    this.addSettingTab(new DadaSettingTab(this.app, this));
    this.schedule();
    // A first round once Obsidian has opened the vault.
    this.app.workspace.onLayoutReady(() => window.setTimeout(() => void this.sync(false), 5000));
  }

  schedule(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.settings.every > 0) {
      this.timer = window.setInterval(() => void this.sync(false), this.settings.every * 60_000);
      this.registerInterval(this.timer);
    }
  }

  async save(): Promise<void> {
    await this.saveData({ settings: this.settings, state: this.state });
  }

  private http: HttpLike = async (req) => {
    const r = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, throw: false });
    let json: unknown = {};
    try {
      json = r.json;
    } catch {
      json = {};
    }
    return { status: r.status, json };
  };

  private vault(): VaultLike {
    const vault = this.app.vault;
    return {
      name: vault.getName(),
      notes: () => vault.getMarkdownFiles().map((f) => ({ path: f.path, mtime: f.stat.mtime })),
      read: (path) => {
        const f = vault.getAbstractFileByPath(path);
        return f instanceof TFile ? vault.cachedRead(f) : Promise.resolve("");
      },
      write: async (path, content) => {
        const p = normalizePath(path);
        const dir = p.split("/").slice(0, -1).join("/");
        if (dir && !(vault.getAbstractFileByPath(dir) instanceof TFolder)) await vault.createFolder(dir).catch(() => undefined);
        const f = vault.getAbstractFileByPath(p);
        if (f instanceof TFile) {
          if ((await vault.read(f)) !== content) await vault.modify(f, content);
        } else await vault.create(p, content);
      },
    };
  }

  async sync(byHand: boolean): Promise<void> {
    if (this.running) return;
    if (!this.settings.server || !this.settings.key) {
      if (byHand) new Notice("Dada Page : ajoutez l'adresse et la clé dans les réglages du plugin.");
      return;
    }
    this.running = true;
    this.showStatus("Synchronisation…");
    try {
      const r = await syncOnce(this.vault(), this.http, this.settings, this.state);
      if (byHand || r.errors.length) new Notice(`${summary(r)}${r.errors.length ? `\n${r.errors.slice(0, 3).join("\n")}` : ""}`);
    } catch (error) {
      this.state.lastError = error instanceof Error ? error.message : String(error);
      if (byHand) new Notice(`Dada Page : ${this.state.lastError}`);
    } finally {
      this.running = false;
      await this.save();
      this.showStatus();
    }
  }

  async test(): Promise<string> {
    const me = (await call(this.http, this.settings, "GET", "me")) as { name: string; person: string; team: string; notes: number };
    return `Relié : clé « ${me.name} » de ${me.person}, équipe ${me.team}. ${me.notes} note${me.notes > 1 ? "s" : ""} déjà retrouvable${me.notes > 1 ? "s" : ""}.`;
  }

  /** Forget what was sent and received: the next round sends and receives everything again. */
  async restart(): Promise<void> {
    this.state = { ...EMPTY_STATE, sent: {} };
    await this.save();
  }

  showStatus(text?: string): void {
    if (!this.status) return;
    if (text) return void this.status.setText(text);
    if (this.state.lastError) this.status.setText("Dada Page : erreur");
    else if (this.state.lastRun) this.status.setText(`Dada Page : ${new Date(this.state.lastRun).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
    else this.status.setText("");
    this.status.setAttr("title", this.state.lastError ?? "Dernière synchronisation avec Dada Page");
  }
}

class DadaSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: DadaPagePlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();
    containerEl.createEl("p", { text: "Vos notes deviennent retrouvables dans Dada Page et par vos agents. Une copie Markdown de vos Docs et Sheets arrive dans votre coffre. Créez la clé dans Dada Page > Réglages > Outils reliés > Obsidian." });

    new Setting(containerEl)
      .setName("Adresse de Dada Page")
      .setDesc("Par exemple https://app.dadapage.com, ou l'adresse de votre installation.")
      .addText((t) =>
        t
          .setPlaceholder("https://app.dadapage.com")
          .setValue(p.settings.server)
          .onChange(async (v) => {
            p.settings.server = v.trim();
            await p.save();
          }),
      );
    new Setting(containerEl)
      .setName("Clé")
      .setDesc("Commence par dpo_. Elle donne accès à vos notes : ne la partagez pas.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("dpo_…")
          .setValue(p.settings.key)
          .onChange(async (v) => {
            p.settings.key = v.trim();
            await p.save();
          });
      })
      .addButton((b) =>
        b.setButtonText("Tester").onClick(async () => {
          try {
            new Notice(await p.test());
          } catch (error) {
            new Notice(`Dada Page : ${error instanceof Error ? error.message : String(error)}`);
          }
        }),
      );
    new Setting(containerEl)
      .setName("Dossiers à retrouver dans Dada")
      .setDesc("Un dossier par ligne. Vide : tout le coffre.")
      .addTextArea((t) =>
        t
          .setPlaceholder("Projets\nTournages")
          .setValue(p.settings.folders)
          .onChange(async (v) => {
            p.settings.folders = v;
            await p.save();
          }),
      );
    new Setting(containerEl)
      .setName("Recevoir une copie de Dada")
      .setDesc("Vos Docs, Sheets, Decks et Canvases en Markdown, dans le dossier ci-dessous.")
      .addToggle((t) =>
        t.setValue(p.settings.receive).onChange(async (v) => {
          p.settings.receive = v;
          await p.save();
        }),
      );
    new Setting(containerEl)
      .setName("Dossier de la copie")
      .setDesc("C'est une copie : ce que vous y changez sera remplacé à la prochaine synchronisation. Il n'est jamais renvoyé à Dada.")
      .addText((t) =>
        t.setValue(p.settings.dadaFolder).onChange(async (v) => {
          p.settings.dadaFolder = v.trim() || "Dada Page";
          await p.save();
        }),
      );
    new Setting(containerEl)
      .setName("Toutes les")
      .setDesc("Minutes entre deux synchronisations. 0 : seulement à la main (commande « Synchroniser maintenant »).")
      .addText((t) =>
        t.setValue(String(p.settings.every)).onChange(async (v) => {
          const n = Math.max(0, Math.min(1440, Math.round(Number(v) || 0)));
          p.settings.every = n;
          await p.save();
          p.schedule();
        }),
      );
    new Setting(containerEl)
      .setName("Tout renvoyer")
      .setDesc(p.state.lastRun ? `Dernière synchronisation : ${new Date(p.state.lastRun).toLocaleString()}.${p.state.lastError ? ` Erreur : ${p.state.lastError}` : ""}` : "Pas encore synchronisé.")
      .addButton((b) =>
        b.setButtonText("Tout renvoyer").onClick(async () => {
          await p.restart();
          await p.sync(true);
          this.display();
        }),
      )
      .addButton((b) =>
        b
          .setButtonText("Synchroniser maintenant")
          .setCta()
          .onClick(async () => {
            await p.sync(true);
            this.display();
          }),
      );
  }
}
