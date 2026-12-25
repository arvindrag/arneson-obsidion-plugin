/**
 * The outline page: a grid whose columns are threads and whose rows are each
 * chunk's ordinal within its own thread, restarting below every break.
 */

import { Doc, layout, Layout, PlacedChunk, Thread, threadUsage } from "./outline";
import * as ops from "./ops";
import { Store } from "./ops";

export interface RenderContext {
	store: Store;
	/** Vault path of the outline file, for the header. */
	path: string;
	/** Asked to create or reveal the note behind a chapter break. */
	openChapter(link: string): void;
	/** Asked for the name of a new chapter note. */
	promptChapter(): Promise<string | null>;
	notify(message: string): void;
}

export interface RenderHandle {
	/** Re-read the store and repaint. */
	refresh(): void;
	destroy(): void;
}

/** Where a selection sits: a chunk, viewed from one of its threads' columns. */
interface Selection {
	index: number;
	threadId: number;
}

/** A thread's color as written, with a readable fallback. */
function colorOf(thread: Thread | undefined): string {
	return thread?.color?.trim() || "var(--text-faint)";
}

/**
 * Washes the card with one stop per thread. Kept faint deliberately: the text
 * on top has to stay readable at every thread count.
 */
function washFor(threads: Thread[]): string {
	if (threads.length === 0) return "var(--background-primary)";
	if (threads.length === 1) {
		return `color-mix(in srgb, ${colorOf(threads[0])} 14%, var(--background-primary))`;
	}
	const stops = threads.map((thread, index) => {
		const position = Math.round((index / (threads.length - 1)) * 100);
		return `color-mix(in srgb, ${colorOf(thread)} 16%, var(--background-primary)) ${position}%`;
	});
	return `linear-gradient(100deg, ${stops.join(", ")})`;
}

/**
 * Swaps `el`'s contents for a textarea. Enter or blur commits, Shift+Enter
 * adds a newline, Escape cancels. `done` gets null when cancelled.
 */
function editInPlace(
	el: HTMLElement,
	text: string,
	done: (text: string | null) => void,
	multiline = true
): void {
	if (el.hasClass("is-editing")) return;
	el.addClass("is-editing");
	const previous = el.innerHTML;
	el.empty();

	const input = el.createEl("textarea", { cls: "arneson-input" });
	input.value = text;
	input.rows = multiline ? Math.max(2, text.split("\n").length) : 1;

	let settled = false;
	const finish = (save: boolean) => {
		if (settled) return;
		settled = true;
		el.removeClass("is-editing");
		el.innerHTML = previous;
		done(save ? input.value : null);
	};

	input.addEventListener("keydown", (event) => {
		// Keep typing away from the grid's own shortcuts.
		event.stopPropagation();
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			finish(true);
		} else if (event.key === "Escape") {
			event.preventDefault();
			finish(false);
		}
	});
	input.addEventListener("blur", () => finish(true));
	input.addEventListener("click", (event) => event.stopPropagation());

	input.focus();
	input.select();
}

class Page {
	private root: HTMLElement;
	private ctx: RenderContext;
	private grid!: HTMLElement;
	private links!: SVGSVGElement;
	private selection: Selection | null = null;
	private view!: Layout;
	private cards = new Map<number, HTMLElement>();
	private headers = new Map<number, HTMLElement>();
	/** Threads whose detail text is expanded. */
	private expanded = new Set<number>();
	private observer: ResizeObserver;
	private destroyed = false;

	constructor(root: HTMLElement, ctx: RenderContext) {
		this.root = root;
		this.ctx = ctx;
		this.observer = new ResizeObserver(() => this.drawLinks());
		this.paint();
	}

	private get doc(): Doc {
		return this.ctx.store.doc;
	}

	destroy(): void {
		this.destroyed = true;
		this.observer.disconnect();
		this.root.empty();
	}

	refresh(): void {
		if (this.destroyed) return;
		this.paint();
	}

	/** One undoable edit, then a repaint. */
	private edit(fn: (doc: Doc) => void): void {
		this.ctx.store.edit(fn);
	}

	// -----------------------------------------------------------------------
	// Painting
	// -----------------------------------------------------------------------

	private paint(): void {
		const scroll = this.root.scrollTop;
		this.root.empty();
		this.cards.clear();
		this.headers.clear();
		this.observer.disconnect();
		this.view = layout(this.doc);

		this.paintTitle();
		this.paintGrid();
		this.restoreSelection();

		this.observer.observe(this.grid);
		this.root.scrollTop = scroll;
		// Links need final geometry, which isn't settled until after layout.
		requestAnimationFrame(() => this.drawLinks());
	}

	private paintTitle(): void {
		const header = this.root.createDiv({ cls: "arneson-head" });
		const title = header.createDiv({ cls: "arneson-book-title", text: this.doc.title });
		title.addEventListener("click", () =>
			editInPlace(
				title,
				this.doc.title,
				(text) => {
					if (text !== null) this.edit((doc) => (doc.title = text.trim() || "Untitled"));
				},
				false
			)
		);
		header.createDiv({ cls: "arneson-path", text: this.ctx.path });
	}

	private paintGrid(): void {
		const columns = this.view.columns;
		this.grid = this.root.createDiv({ cls: "arneson-grid" });
		this.grid.style.setProperty("--arneson-cols", String(Math.max(1, columns.length)));
		this.grid.tabIndex = -1;
		this.grid.addEventListener("keydown", (event) => this.onKeydown(event));

		this.links = this.grid.createSvg("svg", { cls: "arneson-links" });

		this.paintHeaders();

		// Breaks and chunks share one grid, so columns stay aligned throughout.
		for (const placed of this.view.breaks) this.paintBreak(placed.node.kind, placed.node.link, placed);
		for (const placed of this.view.chunks) this.paintChunk(placed);
		this.paintDropLines();
		this.paintAdders();
	}

	private paintHeaders(): void {
		this.view.columns.forEach((thread, column) => {
			const head = this.grid.createDiv({ cls: "arneson-col-head" });
			head.style.gridColumn = `${column + 1} / span 1`;
			head.style.gridRow = "1";
			this.headers.set(thread.id, head);

			const bar = head.createDiv({ cls: "arneson-col-bar" });
			const swatch = bar.createDiv({ cls: "arneson-swatch" });
			swatch.style.background = colorOf(thread);
			swatch.setAttr("aria-label", "Change color");
			swatch.addEventListener("click", (event) => {
				event.stopPropagation();
				this.pickColor(thread);
			});

			const name = bar.createDiv({ cls: "arneson-col-name", text: thread.name });
			name.addEventListener("click", () =>
				editInPlace(
					name,
					thread.name,
					(text) => {
						if (text !== null) {
							this.edit((doc) => ops.setThread(doc, thread.id, { name: text.trim() }));
						}
					},
					false
				)
			);

			const more = bar.createDiv({ cls: "arneson-col-more", text: this.expanded.has(thread.id) ? "▾" : "▸" });
			more.setAttr("aria-label", "Thread notes");
			more.addEventListener("click", (event) => {
				event.stopPropagation();
				if (this.expanded.has(thread.id)) this.expanded.delete(thread.id);
				else this.expanded.add(thread.id);
				this.paint();
			});

			const remove = bar.createDiv({ cls: "arneson-col-x", text: "✕" });
			remove.setAttr("aria-label", "Delete thread");
			remove.addEventListener("click", (event) => {
				event.stopPropagation();
				this.deleteThread(thread);
			});

			if (this.expanded.has(thread.id)) {
				const detail = head.createDiv({
					cls: "arneson-col-detail",
					text: thread.detail || "No notes on this thread.",
				});
				detail.addEventListener("click", () =>
					editInPlace(detail, thread.detail, (text) => {
						if (text !== null) {
							this.edit((doc) => ops.setThread(doc, thread.id, { detail: text.trim() }));
						}
					})
				);
			}

			// The header is the drag source that adds this thread to a chunk.
			head.draggable = true;
			head.addEventListener("dragstart", (event) => {
				event.dataTransfer?.setData("text/arneson", `thread:${thread.id}`);
				this.dragging = "thread";
				head.addClass("is-dragging");
			});
			head.addEventListener("dragend", () => {
				this.dragging = null;
				head.removeClass("is-dragging");
			});

			// Dropping a chunk on a column narrows or moves it to that thread.
			this.acceptChunkDrop(head, thread.id);
		});

		const add = this.grid.createDiv({ cls: "arneson-col-add", text: "+" });
		add.setAttr("aria-label", "Add thread");
		add.style.gridColumn = `${this.view.columns.length + 1} / span 1`;
		add.style.gridRow = "1";
		add.addEventListener("click", () => this.edit((doc) => ops.addThread(doc)));
	}

	private paintBreak(kind: "chapter" | "arc", link: string, placed: { index: number; row: number }): void {
		const el = this.grid.createDiv({ cls: `arneson-break is-${kind}` });
		el.style.gridColumn = "1 / -1";
		el.style.gridRow = String(placed.row + 2);

		el.createSpan({ cls: "arneson-break-kind", text: kind });
		const label = el.createSpan({ cls: "arneson-break-link", text: link });
		label.addEventListener("click", () => this.ctx.openChapter(link));

		el.draggable = true;
		el.addEventListener("dragstart", (event) => {
			event.dataTransfer?.setData("text/arneson", `node:${placed.index}`);
			this.dragging = "node";
			el.addClass("is-dragging");
		});
		el.addEventListener("dragend", () => {
			this.dragging = null;
			el.removeClass("is-dragging");
		});
	}

	private paintChunk(placed: PlacedChunk): void {
		const chunk = placed.node;
		const threads = chunk.threads
			.map((id) => this.doc.threads.find((thread) => thread.id === id))
			.filter((thread): thread is Thread => thread !== undefined);

		const card = this.grid.createDiv({ cls: "arneson-chunk" });
		card.style.gridColumn = `${placed.col + 1} / span ${placed.span}`;
		card.style.gridRow = String(placed.row + 2);
		card.style.background = washFor(threads);
		if (placed.orphan) card.addClass("is-orphan");
		this.cards.set(placed.index, card);

		const remove = card.createDiv({ cls: "arneson-chunk-x", text: "✕" });
		remove.setAttr("aria-label", "Delete chunk");
		remove.addEventListener("click", (event) => {
			event.stopPropagation();
			this.edit((doc) => ops.removeNode(doc, placed.index));
		});

		const title = card.createDiv({ cls: "arneson-chunk-title", text: chunk.title });
		if (chunk.body) card.createDiv({ cls: "arneson-chunk-body", text: chunk.body });

		if (placed.orphan) {
			card.createDiv({
				cls: "arneson-badge",
				text: `unknown thread ${chunk.threads.join(", ") || "(none)"}`,
			});
		}

		card.addEventListener("click", () => {
			this.select(placed.index, chunk.threads[0] ?? this.view.columns[0]?.id);
			this.grid.focus();
		});
		title.addEventListener("dblclick", () => this.editChunk(placed.index));

		card.draggable = true;
		card.addEventListener("dragstart", (event) => {
			event.dataTransfer?.setData("text/arneson", `node:${placed.index}`);
			this.dragging = "node";
			card.addClass("is-dragging");
		});
		card.addEventListener("dragend", () => {
			this.dragging = null;
			card.removeClass("is-dragging");
		});

		// A thread header dropped on a chunk adds that thread to it.
		card.addEventListener("dragover", (event) => {
			if (this.dragKind(event) !== "thread") return;
			event.preventDefault();
			card.addClass("is-drop");
		});
		card.addEventListener("dragleave", () => card.removeClass("is-drop"));
		card.addEventListener("drop", (event) => {
			card.removeClass("is-drop");
			const payload = this.payload(event);
			if (!payload?.startsWith("thread:")) return;
			event.preventDefault();
			const threadId = Number(payload.slice("thread:".length));
			this.edit((doc) => ops.addThreadTo(doc, placed.index, threadId));
		});
	}

	/**
	 * Full-width strips between rows: the drop targets for reordering chunks
	 * and moving breaks, and the hover affordance for inserting a break.
	 */
	private paintDropLines(): void {
		const order = [...this.view.breaks, ...this.view.chunks].sort((a, b) => a.row - b.row);
		const seen = new Set<number>();
		const slots: { row: number; index: number }[] = [];
		for (const placed of order) {
			if (seen.has(placed.row)) continue;
			seen.add(placed.row);
			slots.push({ row: placed.row, index: placed.index });
		}
		slots.push({ row: this.view.rows, index: this.doc.nodes.length });

		for (const slot of slots) {
			const line = this.grid.createDiv({ cls: "arneson-dropline" });
			line.style.gridColumn = "1 / -1";
			line.style.gridRow = String(slot.row + 2);

			const insert = line.createDiv({ cls: "arneson-insert", text: "+ chapter break" });
			insert.addEventListener("click", (event) => {
				event.stopPropagation();
				void this.insertChapter(slot.index);
			});

			line.addEventListener("dragover", (event) => {
				if (this.dragKind(event) !== "node") return;
				event.preventDefault();
				line.addClass("is-drop");
			});
			line.addEventListener("dragleave", () => line.removeClass("is-drop"));
			line.addEventListener("drop", (event) => {
				line.removeClass("is-drop");
				const payload = this.payload(event);
				if (!payload?.startsWith("node:")) return;
				event.preventDefault();
				const from = Number(payload.slice("node:".length));
				this.edit((doc) => ops.moveNode(doc, from, slot.index));
			});
		}
	}

	/** A + at the foot of each column, appending a chunk to that thread. */
	private paintAdders(): void {
		this.view.columns.forEach((thread, column) => {
			const add = this.grid.createDiv({ cls: "arneson-add", text: "+" });
			add.setAttr("aria-label", `Add chunk to ${thread.name}`);
			add.style.gridColumn = `${column + 1} / span 1`;
			// One row below the trailing drop strip, which also sits at rows + 2.
			add.style.gridRow = String(this.view.rows + 3);
			add.addEventListener("click", () => {
				let created = -1;
				this.edit((doc) => (created = ops.appendToThread(doc, thread.id)));
				this.select(created, thread.id);
				this.grid.focus();
			});
		});
	}

	/** Lets `el` accept a chunk drag, narrowing or moving it to `threadId`. */
	private acceptChunkDrop(el: HTMLElement, threadId: number): void {
		el.addEventListener("dragover", (event) => {
			if (this.dragKind(event) !== "node") return;
			event.preventDefault();
			el.addClass("is-drop");
		});
		el.addEventListener("dragleave", () => el.removeClass("is-drop"));
		el.addEventListener("drop", (event) => {
			el.removeClass("is-drop");
			const payload = this.payload(event);
			if (!payload?.startsWith("node:")) return;
			event.preventDefault();
			const index = Number(payload.slice("node:".length));
			if (this.doc.nodes[index]?.kind !== "chunk") return;
			this.edit((doc) => ops.narrowTo(doc, index, threadId));
		});
	}

	private payload(event: DragEvent): string | null {
		return event.dataTransfer?.getData("text/arneson") || null;
	}

	/**
	 * What's being dragged. dataTransfer can't be read during dragover, so the
	 * kind is carried as a type on the transfer instead.
	 */
	private dragKind(event: DragEvent): "node" | "thread" | null {
		const types = event.dataTransfer?.types ?? [];
		if (!Array.prototype.includes.call(types, "text/arneson")) return null;
		return this.dragging;
	}

	private dragging: "node" | "thread" | null = null;

	// -----------------------------------------------------------------------
	// Links
	// -----------------------------------------------------------------------

	/**
	 * The dotted chains. Drawn as an overlay rather than with borders because a
	 * line has to run from one card's edge to the next card in the same thread,
	 * skipping whatever sits between them.
	 */
	private drawLinks(): void {
		if (this.destroyed || !this.links) return;
		while (this.links.firstChild) this.links.firstChild.remove();

		const box = this.grid.getBoundingClientRect();
		this.links.setAttr("width", String(box.width));
		this.links.setAttr("height", String(box.height));
		this.links.setAttr("viewBox", `0 0 ${box.width} ${box.height}`);

		const centers = new Map<number, number>();
		for (const [id, head] of this.headers) {
			const rect = head.getBoundingClientRect();
			centers.set(id, rect.left - box.left + rect.width / 2);
		}

		for (const thread of this.view.columns) {
			const chain = this.view.chains.get(thread.id) ?? [];
			const x = centers.get(thread.id);
			if (x === undefined) continue;

			for (let i = 0; i + 1 < chain.length; i++) {
				const from = this.cards.get(chain[i].index)?.getBoundingClientRect();
				const to = this.cards.get(chain[i + 1].index)?.getBoundingClientRect();
				if (!from || !to) continue;
				this.line(
					x,
					from.bottom - box.top,
					x,
					to.top - box.top,
					colorOf(thread)
				);
			}

			// Non-adjacent threads: reach across instead of spanning.
			for (const placed of chain) {
				const reaches = placed.reach.includes(this.view.columns.indexOf(thread));
				if (!reaches) continue;
				const rect = this.cards.get(placed.index)?.getBoundingClientRect();
				if (!rect) continue;
				const y = rect.top - box.top + rect.height / 2;
				this.line(rect.right - box.left, y, x, y, colorOf(thread));
			}
		}
	}

	private line(x1: number, y1: number, x2: number, y2: number, color: string): void {
		const line = this.links.createSvg("line");
		line.setAttr("x1", String(x1));
		line.setAttr("y1", String(y1));
		line.setAttr("x2", String(x2));
		line.setAttr("y2", String(y2));
		line.setAttr("stroke", color);
		line.setAttr("stroke-width", "1.5");
		line.setAttr("stroke-dasharray", "2 4");
		line.setAttr("stroke-linecap", "round");
	}

	// -----------------------------------------------------------------------
	// Selection and keys
	// -----------------------------------------------------------------------

	private select(index: number, threadId: number | undefined): void {
		if (threadId === undefined) return;
		this.cards.get(this.selection?.index ?? -1)?.removeClass("is-selected");
		this.selection = { index, threadId };
		const card = this.cards.get(index);
		card?.addClass("is-selected");
		card?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}

	/** Reapplies the selection after a repaint, clamping to what still exists. */
	private restoreSelection(): void {
		const current = this.selection;
		if (!current) return;
		if (this.doc.nodes[current.index]?.kind === "chunk") {
			this.select(current.index, current.threadId);
			return;
		}
		// The chunk it pointed at is gone: take the nearest surviving one.
		this.selection = null;
		const nearest = this.view.chunks.reduce<PlacedChunk | null>((best, placed) => {
			if (!best) return placed;
			const closer = Math.abs(placed.index - current.index) < Math.abs(best.index - current.index);
			return closer ? placed : best;
		}, null);
		if (nearest) this.select(nearest.index, nearest.node.threads[0]);
	}

	private placedFor(index: number): PlacedChunk | undefined {
		return this.view.chunks.find((placed) => placed.index === index);
	}

	private editChunk(index: number): void {
		const node = this.doc.nodes[index];
		if (node?.kind !== "chunk") return;
		const card = this.cards.get(index);
		if (!card) return;
		const text = node.body ? `${node.title}\n${node.body}` : node.title;
		editInPlace(card, text, (next) => {
			if (next !== null) {
				const [title, ...body] = next.split("\n");
				this.edit((doc) => ops.setText(doc, index, title, body.join("\n").trim()));
			}
			this.grid.focus();
		});
	}

	private onKeydown(event: KeyboardEvent): void {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
			event.preventDefault();
			if (event.shiftKey) this.ctx.store.redo();
			else this.ctx.store.undo();
			return;
		}

		const current = this.selection;
		if (!current) {
			const first = this.view.chunks[0];
			if (first) {
				this.select(first.index, first.node.threads[0]);
				event.preventDefault();
			}
			return;
		}

		const placed = this.placedFor(current.index);
		if (!placed) return;
		const chain = this.view.chains.get(current.threadId) ?? [];
		const position = chain.findIndex((candidate) => candidate.index === current.index);

		switch (event.key) {
			case "Enter":
				this.editChunk(current.index);
				break;

			case "ArrowDown":
				if (event.shiftKey) {
					let created = -1;
					this.edit((doc) => (created = ops.insertAfter(doc, current.index, placed.node.threads)));
					this.select(created, current.threadId);
					this.editChunk(created);
				} else if (position + 1 < chain.length) {
					this.select(chain[position + 1].index, current.threadId);
				}
				break;

			case "ArrowUp":
				if (position > 0) this.select(chain[position - 1].index, current.threadId);
				break;

			case "ArrowRight":
				this.step(placed, 1);
				break;

			case "ArrowLeft":
				this.step(placed, -1);
				break;

			case "Backspace":
			case "Delete":
				this.edit((doc) => ops.removeNode(doc, current.index));
				break;

			default:
				return;
		}
		event.preventDefault();
	}

	/**
	 * Moves to the parallel chunk in the next occupied column on the same row,
	 * stopping at the ends rather than wrapping.
	 */
	private step(from: PlacedChunk, direction: 1 | -1): void {
		const start = direction === 1 ? from.col + from.span : from.col - 1;
		for (
			let column = start;
			column >= 0 && column < this.view.columns.length;
			column += direction
		) {
			const target = this.view.chunks.find(
				(placed) =>
					placed.row === from.row && column >= placed.col && column < placed.col + placed.span
			);
			if (target) {
				this.select(target.index, this.view.columns[column].id);
				return;
			}
		}
	}

	// -----------------------------------------------------------------------
	// Threads and chapters
	// -----------------------------------------------------------------------

	private pickColor(thread: Thread): void {
		const input = this.root.createEl("input", { type: "color" });
		input.style.position = "fixed";
		input.style.opacity = "0";
		input.value = /^#[0-9a-f]{6}$/i.test(thread.color) ? thread.color : "#4a90d9";
		input.addEventListener("change", () => {
			this.edit((doc) => ops.setThread(doc, thread.id, { color: input.value }));
			input.remove();
		});
		input.click();
	}

	/** Blocked while chunks still carry the thread — never cascades. */
	private deleteThread(thread: Thread): void {
		const carried = threadUsage(this.doc, thread.id);
		if (carried > 0) {
			this.ctx.notify(
				`"${thread.name}" still carries ${carried} chunk${carried === 1 ? "" : "s"}. ` +
					"Move them to another thread first."
			);
			return;
		}
		if (this.doc.threads.length <= 1) {
			this.ctx.notify("An outline needs at least one thread.");
			return;
		}
		this.edit((doc) => ops.deleteThread(doc, thread.id));
	}

	private async insertChapter(before: number): Promise<void> {
		const link = await this.ctx.promptChapter();
		if (!link) return;
		this.edit((doc) => ops.insertBreak(doc, before, "chapter", link));
		this.ctx.openChapter(link);
	}
}

export function render(root: HTMLElement, ctx: RenderContext): RenderHandle {
	root.empty();
	const page = new Page(root, ctx);
	return {
		refresh: () => page.refresh(),
		destroy: () => page.destroy(),
	};
}
