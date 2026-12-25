import { ItemView, Modal, Notice, Plugin, Setting, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { Doc, emptyDoc, parse, serialize } from "./outline";
import { ChangeReason, Store } from "./ops";
import { render, RenderHandle } from "./render";
import {
	ArnesonSettings,
	ArnesonSettingTab,
	DEFAULT_SETTINGS,
	normalizePath,
} from "./settings";

const VIEW_TYPE_OUTLINE = "arneson-outline-view";
/** Long enough that a burst of typing is one write, short enough to feel saved. */
const WRITE_DELAY = 500;

/** Asks for a chapter note's name. */
class ChapterModal extends Modal {
	private value = "";

	constructor(app: ItemView["app"], private done: (name: string | null) => void) {
		super(app);
	}

	onOpen(): void {
		this.setTitle("New chapter break");
		new Setting(this.contentEl).setName("Chapter note").addText((text) => {
			text.setPlaceholder("02 The Mountain").onChange((value) => (this.value = value));
			text.inputEl.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					this.commit();
				}
			});
			window.setTimeout(() => text.inputEl.focus(), 0);
		});
		new Setting(this.contentEl).addButton((button) =>
			button
				.setButtonText("Create")
				.setCta()
				.onClick(() => this.commit())
		);
	}

	private commit(): void {
		const name = this.value.trim();
		this.done(name || null);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** The outline pane: owns the file, the store, and the page. */
class OutlineView extends ItemView {
	private page: RenderHandle | null = null;
	private store: Store | null = null;
	private file: TFile | null = null;
	private writeTimer: number | null = null;
	/** Text this view last wrote, so its own vault events are ignored. */
	private lastWritten: string | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: ArnesonPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_OUTLINE;
	}

	getDisplayText(): string {
		return "Outline";
	}

	getIcon(): string {
		return "list-tree";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("arneson-view");
		await this.loadOutline();

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file.path !== this.file?.path) return;
				void this.reloadFromDisk();
			})
		);
	}

	async onClose(): Promise<void> {
		await this.flush();
		this.page?.destroy();
		this.page = null;
		this.contentEl.empty();
	}

	private async loadOutline(): Promise<void> {
		const path = this.plugin.outlinePath();
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			this.contentEl.setText(`Arneson: ${path} is missing.`);
			return;
		}
		this.file = file;

		const text = await this.app.vault.read(file);
		const doc = parse(text);
		this.store = new Store(doc, (reason) => this.onStoreChange(reason));
		this.paint();
	}

	/** An external write wins over whatever is in memory. */
	private async reloadFromDisk(): Promise<void> {
		if (!this.file || !this.store) return;
		const text = await this.app.vault.read(this.file);
		// Our own debounced write comes back as a modify event; ignore it.
		if (text === this.lastWritten) return;

		this.store.reload(parse(text));
		new Notice("Arneson: outline reloaded — the file changed on disk.");
	}

	private onStoreChange(reason: ChangeReason): void {
		this.page?.refresh();
		if (reason !== "reload") this.scheduleWrite();
	}

	private scheduleWrite(): void {
		if (this.writeTimer !== null) window.clearTimeout(this.writeTimer);
		this.writeTimer = window.setTimeout(() => void this.flush(), WRITE_DELAY);
	}

	/** Writes pending changes now. Called on close and on pane blur. */
	private async flush(): Promise<void> {
		if (this.writeTimer !== null) {
			window.clearTimeout(this.writeTimer);
			this.writeTimer = null;
		}
		if (!this.file || !this.store) return;

		const text = serialize(this.store.doc);
		if (text === this.lastWritten) return;
		this.lastWritten = text;
		try {
			await this.app.vault.modify(this.file, text);
		} catch (err) {
			console.error("Arneson: could not write the outline", err);
			new Notice("Arneson: could not write the outline.");
		}
	}

	private paint(): void {
		const store = this.store;
		if (!store) return;

		this.contentEl.empty();
		this.page?.destroy();
		this.page = render(this.contentEl, {
			store,
			path: this.file?.path ?? "",
			openChapter: (link) => void this.plugin.openChapter(link),
			promptChapter: () =>
				new Promise((resolve) => new ChapterModal(this.app, resolve).open()),
			notify: (message) => new Notice(`Arneson: ${message}`),
		});
	}
}

export default class ArnesonPlugin extends Plugin {
	settings: ArnesonSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_OUTLINE, (leaf: WorkspaceLeaf) => new OutlineView(leaf, this));
		this.addSettingTab(new ArnesonSettingTab(this.app, this));

		this.addRibbonIcon("list-tree", "Open outline", () => {
			void this.openOutline();
		});

		this.addCommand({
			id: "open-outline",
			name: "Open outline",
			callback: () => {
				void this.openOutline();
			},
		});
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** The configured outline's vault path, or "" if either setting is blank. */
	outlinePath(): string {
		const folder = normalizePath(this.settings.outlineFolder);
		const file = normalizePath(this.settings.outlineFile);
		return folder && file ? `${folder}/${file}` : "";
	}

	/**
	 * Creates the configured folders and outline file if they aren't there yet.
	 * Called when the settings are saved, so a fresh install becomes usable
	 * without the user having to make the files by hand. Each setting is
	 * skipped while it's blank.
	 */
	async ensurePaths(): Promise<void> {
		const folder = normalizePath(this.settings.outlineFolder);
		const file = normalizePath(this.settings.outlineFile);
		const writing = normalizePath(this.settings.writingFolder);
		const created: string[] = [];

		try {
			if (folder) {
				if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) {
					await this.app.vault.createFolder(folder);
					created.push(folder);
				}

				if (file) {
					const path = `${folder}/${file}`;
					if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) {
						await this.app.vault.create(path, serialize(emptyDoc()));
						created.push(path);
					}
				}
			}

			if (writing && !(this.app.vault.getAbstractFileByPath(writing) instanceof TFolder)) {
				await this.app.vault.createFolder(writing);
				created.push(writing);
			}
		} catch (err) {
			console.error("Arneson: could not create the configured paths", err);
			new Notice("Arneson: could not create the configured folders.");
			return;
		}

		if (created.length > 0) new Notice(`Arneson: created ${created.join(", ")}.`);
	}

	/** Opens a chapter note, creating it in the Writing folder when missing. */
	async openChapter(link: string): Promise<void> {
		const writing = normalizePath(this.settings.writingFolder);
		if (!writing) {
			new Notice("Arneson: no writing folder is set.");
			return;
		}

		const path = `${writing}/${link}.md`;
		let file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			try {
				if (!(this.app.vault.getAbstractFileByPath(writing) instanceof TFolder)) {
					await this.app.vault.createFolder(writing);
				}
				file = await this.app.vault.create(path, `# ${link}\n`);
				new Notice(`Arneson: created ${path}.`);
			} catch (err) {
				console.error(`Arneson: could not create ${path}`, err);
				new Notice(`Arneson: could not create ${path}.`);
				return;
			}
		}

		if (file instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(file);
	}

	/**
	 * Reveals the outline pane, opening one if it isn't already up. There's
	 * nothing to show until both settings point at a file that exists, so
	 * anything missing becomes a toast linking to the settings tab.
	 */
	async openOutline(): Promise<void> {
		if (!this.checkSettings()) return;

		const { workspace } = this.app;

		const existing = workspace.getLeavesOfType(VIEW_TYPE_OUTLINE);
		if (existing.length > 0) {
			await workspace.revealLeaf(existing[0]);
			return;
		}

		const leaf = workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_OUTLINE, active: true });
		await workspace.revealLeaf(leaf);
	}

	/**
	 * True when every configured path is set and present in the vault.
	 * Otherwise toasts what's missing and returns false.
	 */
	private checkSettings(): boolean {
		const folder = normalizePath(this.settings.outlineFolder);
		const file = normalizePath(this.settings.outlineFile);
		const writing = normalizePath(this.settings.writingFolder);
		const problems: string[] = [];

		if (!folder) {
			problems.push("No outline folder is set.");
		} else if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) {
			problems.push(`The outline folder "${folder}" doesn't exist.`);
		}

		if (!file) {
			problems.push("No outline file is set.");
		} else if (
			folder &&
			!(this.app.vault.getAbstractFileByPath(`${folder}/${file}`) instanceof TFile)
		) {
			problems.push(`The outline file "${file}" doesn't exist in "${folder}".`);
		}

		if (!writing) {
			problems.push("No writing folder is set.");
		} else if (!(this.app.vault.getAbstractFileByPath(writing) instanceof TFolder)) {
			problems.push(`The writing folder "${writing}" doesn't exist.`);
		}

		if (problems.length === 0) return true;

		this.notifyMissing(problems);
		return false;
	}

	/** A toast listing what's missing, with a link into this plugin's settings. */
	private notifyMissing(problems: string[]): void {
		const frag = document.createDocumentFragment();
		frag.createDiv({ text: "Arneson can't open the outline:" });
		const list = frag.createEl("ul");
		for (const problem of problems) list.createEl("li", { text: problem });

		const link = frag.createEl("a", { text: "Open Arneson settings", href: "#" });
		link.addEventListener("click", (event) => {
			event.preventDefault();
			this.openSettings();
		});

		// Long enough to read the list and reach the link.
		new Notice(frag, 15000);
	}

	/** Opens this plugin's tab in Obsidian's settings. */
	private openSettings(): void {
		// `setting` isn't in the public API's App type.
		const setting = (this.app as unknown as {
			setting?: { open(): void; openTabById(id: string): void };
		}).setting;
		setting?.open();
		setting?.openTabById(this.manifest.id);
	}
}
