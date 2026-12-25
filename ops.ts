/**
 * Every mutation of the outline, and the undo stack behind them.
 *
 * Undo is snapshot-based rather than operation-inverting: an outline is small
 * enough that cloning it per edit costs nothing, and it makes every mutation
 * below a plain function that can't get its inverse wrong.
 */

import { Break, Chunk, Doc, nextThreadId, OutlineNode, Thread, threadUsage } from "./outline";

const clone = (doc: Doc): Doc => JSON.parse(JSON.stringify(doc)) as Doc;

export type ChangeReason = "edit" | "undo" | "redo" | "reload";

export class Store {
	private past: Doc[] = [];
	private future: Doc[] = [];

	constructor(
		public doc: Doc,
		private onChange: (reason: ChangeReason) => void,
		/** Session-scoped, so a generous cap is still cheap. */
		private cap = 200
	) {}

	get canUndo(): boolean {
		return this.past.length > 0;
	}

	get canRedo(): boolean {
		return this.future.length > 0;
	}

	/** Applies `fn` to the document, recording it as one undoable step. */
	edit(fn: (doc: Doc) => void): void {
		const before = clone(this.doc);
		fn(this.doc);
		this.past.push(before);
		if (this.past.length > this.cap) this.past.shift();
		this.future = [];
		this.onChange("edit");
	}

	undo(): void {
		const previous = this.past.pop();
		if (!previous) return;
		this.future.push(clone(this.doc));
		this.doc = previous;
		this.onChange("undo");
	}

	redo(): void {
		const next = this.future.pop();
		if (!next) return;
		this.past.push(clone(this.doc));
		this.doc = next;
		this.onChange("redo");
	}

	/** Takes a document from disk. External change wins, so history is dropped. */
	reload(doc: Doc): void {
		this.doc = doc;
		this.past = [];
		this.future = [];
		this.onChange("reload");
	}
}

// ---------------------------------------------------------------------------
// Chunks
// ---------------------------------------------------------------------------

export function newChunk(threads: number[]): Chunk {
	return { kind: "chunk", title: "New chunk", body: "", threads: [...threads] };
}

/** Inserts a chunk directly after `index`, inheriting `threads`. */
export function insertAfter(doc: Doc, index: number, threads: number[]): number {
	doc.nodes.splice(index + 1, 0, newChunk(threads));
	return index + 1;
}

/** Appends a chunk carrying just `threadId` to the end of the outline. */
export function appendToThread(doc: Doc, threadId: number): number {
	doc.nodes.push(newChunk([threadId]));
	return doc.nodes.length - 1;
}

export function removeNode(doc: Doc, index: number): void {
	doc.nodes.splice(index, 1);
}

export function setText(doc: Doc, index: number, title: string, body: string): void {
	const node = doc.nodes[index];
	if (node?.kind !== "chunk") return;
	node.title = title.trim() || "Untitled chunk";
	node.body = body;
}

/**
 * Moves the node at `from` so it sits at position `before` in the original
 * numbering. Used by both chunk reordering and chapter-break dragging.
 */
export function moveNode(doc: Doc, from: number, before: number): number {
	if (from === before || from + 1 === before) return from;
	const [node] = doc.nodes.splice(from, 1);
	const target = before > from ? before - 1 : before;
	doc.nodes.splice(target, 0, node);
	return target;
}

/**
 * Narrows a chunk to a single thread. Dragging a chunk into a column both
 * moves a single-thread chunk and collapses a spanning one, which are the
 * same operation from the document's point of view.
 */
export function narrowTo(doc: Doc, index: number, threadId: number): void {
	const node = doc.nodes[index];
	if (node?.kind !== "chunk") return;
	node.threads = [threadId];
}

/** Adds a thread to a chunk, keeping thread order stable. */
export function addThreadTo(doc: Doc, index: number, threadId: number): void {
	const node = doc.nodes[index];
	if (node?.kind !== "chunk" || node.threads.includes(threadId)) return;
	node.threads.push(threadId);
	const order = new Map(doc.threads.map((thread, position) => [thread.id, position]));
	node.threads.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

// ---------------------------------------------------------------------------
// Breaks
// ---------------------------------------------------------------------------

export function insertBreak(doc: Doc, before: number, kind: Break["kind"], link: string): number {
	const node: OutlineNode = { kind, link };
	doc.nodes.splice(before, 0, node);
	return before;
}

export function setBreakLink(doc: Doc, index: number, link: string): void {
	const node = doc.nodes[index];
	if (node?.kind === "chapter" || node?.kind === "arc") node.link = link;
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

const PALETTE = ["blue", "green", "red", "purple", "orange", "teal", "pink", "yellow"];

export function addThread(doc: Doc): Thread {
	const thread: Thread = {
		id: nextThreadId(doc),
		name: `Thread ${doc.threads.length + 1}`,
		detail: "",
		color: PALETTE[doc.threads.length % PALETTE.length],
	};
	doc.threads.push(thread);
	return thread;
}

export function setThread(doc: Doc, id: number, patch: Partial<Omit<Thread, "id">>): void {
	const thread = doc.threads.find((candidate) => candidate.id === id);
	if (thread) Object.assign(thread, patch);
}

/**
 * Deleting a thread is blocked while chunks still carry it: cascading would
 * strip markers and leave chunks with no thread at all, which the grid has no
 * place for. Returns the blocking count, or 0 when the delete went through.
 */
export function deleteThread(doc: Doc, id: number): number {
	const used = threadUsage(doc, id);
	if (used > 0) return used;
	if (doc.threads.length <= 1) return -1;
	doc.threads = doc.threads.filter((thread) => thread.id !== id);
	return 0;
}
