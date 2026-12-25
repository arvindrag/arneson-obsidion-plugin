export interface RenderContext {
	/** Usually the file's basename, or whatever the host wants in the header. */
	title: string;
}

export interface RenderHandle {
	/** Swap in new data (a different file, or a reload from disk). */
	setContext(ctx: RenderContext): void;
	destroy(): void;
}

/** Builds the page into `root`. The host view supplies data via setContext(). */
export function render(root: HTMLElement, ctx: RenderContext): RenderHandle {
	root.empty();
	const title = root.createDiv({ cls: "arneson-title" });
	let destroyed = false;

	const paint = (next: RenderContext) => {
		title.setText(next.title);
	};
	paint(ctx);

	return {
		setContext(next) {
			if (destroyed) return;
			paint(next);
		},
		destroy() {
			destroyed = true;
			root.empty();
		},
	};
}
