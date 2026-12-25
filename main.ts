import { ItemView, Plugin, WorkspaceLeaf } from "obsidian";
import { render, RenderContext, RenderHandle } from "./render";

const VIEW_TYPE_OUTLINE = "arneson-outline-view";

/** A workspace pane hosting the generated page. */
class OutlineView extends ItemView {
	private page: RenderHandle | null = null;

	constructor(leaf: WorkspaceLeaf) {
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

	private context(): RenderContext {
		return { title: this.getDisplayText() };
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("arneson-view");
		this.page = render(this.contentEl, this.context());
	}

	async onClose(): Promise<void> {
		this.page?.destroy();
		this.page = null;
		this.contentEl.empty();
	}
}

export default class ArnesonPlugin extends Plugin {
	async onload(): Promise<void> {
		this.registerView(VIEW_TYPE_OUTLINE, (leaf: WorkspaceLeaf) => new OutlineView(leaf));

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

	/** Reveals the outline pane, opening one if it isn't already up. */
	async openOutline(): Promise<void> {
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
}
