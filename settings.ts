import { App, PluginSettingTab, Setting } from "obsidian";
import type ArnesonPlugin from "./main";

export interface ArnesonSettings {
	/** Vault-relative folder holding the outline's notes. */
	outlineFolder: string;
	/** The outline file itself, relative to `outlineFolder`. */
	outlineFile: string;
	/** Vault folder holding the book's chapters. */
	writingFolder: string;
}

export const DEFAULT_SETTINGS: ArnesonSettings = {
	outlineFolder: "./arneson-notes",
	outlineFile: "outline.md",
	writingFolder: "./writing",
};

/**
 * Turns a user-typed path into a vault path: drops a leading `./` and any
 * surrounding slashes or whitespace. Returns "" when nothing is configured,
 * which callers treat as the setting being missing.
 */
export function normalizePath(raw: string): string {
	return raw
		.trim()
		.replace(/^\.\//, "")
		.replace(/^\/+|\/+$/g, "")
		.trim();
}

export class ArnesonSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ArnesonPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		this.addPathSetting(
			"Outline folder",
			"Vault folder the outline reads and writes its notes in.",
			"outlineFolder"
		);

		this.addPathSetting("Outline file", "The outline file inside that folder.", "outlineFile");

		this.addPathSetting(
			"Writing folder",
			"Vault folder holding the chapters of the book itself.",
			"writingFolder"
		);
	}

	hide(): void {
		// Catches a value typed and then dismissed without leaving the field.
		void this.plugin.ensurePaths();
	}

	/**
	 * A text field bound to one path setting. Every keystroke saves, but the
	 * folders and file are only created once the field is done being edited —
	 * otherwise typing "notes" would leave behind an "n" and an "no".
	 */
	private addPathSetting(name: string, desc: string, key: keyof ArnesonSettings): void {
		new Setting(this.containerEl)
			.setName(name)
			.setDesc(desc)
			.addText((text) => {
				text
					.setPlaceholder(DEFAULT_SETTINGS[key])
					.setValue(this.plugin.settings[key])
					.onChange(async (value) => {
						this.plugin.settings[key] = value;
						await this.plugin.saveSettings();
					});

				const commit = () => void this.plugin.ensurePaths();
				text.inputEl.addEventListener("blur", commit);
				text.inputEl.addEventListener("keydown", (event) => {
					if (event.key === "Enter") commit();
				});
			});
	}
}
