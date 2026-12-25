/**
 * The outline document: parsing, serializing and grid layout.
 *
 * The plugin solely owns `outline.md`, so writes are canonical — the shapes
 * emitted here are the only ones it produces, even where the parser is laxer.
 * Lines it cannot understand are kept verbatim as `Unparsed` nodes so nothing
 * is ever silently dropped.
 */

export interface Thread {
	/** Permanent id, assigned once and never reused. */
	id: number;
	name: string;
	/** Free-text notes on the thread, shown in its expanded header. */
	detail: string;
	/** A CSS color word or hex, as written in `%%color:…%%`. */
	color: string;
}

export interface Chunk {
	kind: "chunk";
	title: string;
	/** Optional free text; newlines become separate child bullets on write. */
	body: string;
	/** Thread ids, in the order written. Never empty in a valid document. */
	threads: number[];
}

export interface Break {
	kind: "chapter" | "arc";
	/** The target note's name, without the brackets. */
	link: string;
}

/** A line the parser didn't recognise, carried through untouched. */
export interface Unparsed {
	kind: "unparsed";
	raw: string[];
}

export type OutlineNode = Chunk | Break | Unparsed;

export interface Doc {
	title: string;
	threads: Thread[];
	/** Flat and interleaved, exactly as it sits in the file. */
	nodes: OutlineNode[];
}

const TITLE_RE = /^#\s+Title:\s*(.*)$/;
const THREADS_HEAD_RE = /^##\s+Threads\s*$/i;
const OUTLINE_HEAD_RE = /^##\s+Outline\s*$/i;
const THREAD_ITEM_RE = /^(\d+)\.\s*(.*)$/;
const ITEM_RE = /^[-*]\s+(.*)$/;
const CHILD_RE = /^(?:\t|\s{2,})[-*]\s+(.*)$/;
const COLOR_RE = /^%%\s*color:\s*([^%]+?)\s*%%$/;
// `theme:` is the pre-rename spelling; read it, never write it.
const THREAD_MARK_RE = /^%%\s*(?:thread|theme):\s*\d+\s*(?:,\s*(?:thread|theme):\s*\d+\s*)*%%$/;
const THREAD_ID_RE = /(?:thread|theme):\s*(\d+)/g;
const BREAK_RE = /^%%\s*(chapter|arc):\s*\[\[([^\]]+)\]\]\s*%%$/;

const isChild = (line: string) => CHILD_RE.test(line);

export function emptyDoc(): Doc {
	return {
		title: "Untitled",
		threads: [{ id: 1, name: "Thread 1", detail: "", color: "blue" }],
		nodes: [],
	};
}

/**
 * Reads `outline.md`. Never throws and never returns null: an unreadable file
 * degrades into `Unparsed` nodes rather than an empty outline, so a bad parse
 * can't destroy the author's work on the next write.
 */
export function parse(text: string): Doc {
	const lines = text.split("\n");
	const doc: Doc = { title: "Untitled", threads: [], nodes: [] };
	let section: "none" | "threads" | "outline" = "none";
	let i = 0;

	/** Collects the indented bullets belonging to the item at `i`. */
	const takeChildren = (): string[] => {
		const children: string[] = [];
		while (i + 1 < lines.length && isChild(lines[i + 1])) {
			children.push(CHILD_RE.exec(lines[++i])![1]);
		}
		return children;
	};

	/** Keeps an item and its children verbatim. */
	const keepRaw = (): Unparsed => {
		const raw = [lines[i]];
		while (i + 1 < lines.length && isChild(lines[i + 1])) raw.push(lines[++i]);
		return { kind: "unparsed", raw };
	};

	for (; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim() === "") continue;

		const title = TITLE_RE.exec(line);
		if (title) {
			doc.title = title[1].trim() || "Untitled";
			continue;
		}
		if (THREADS_HEAD_RE.test(line)) {
			section = "threads";
			continue;
		}
		if (OUTLINE_HEAD_RE.test(line)) {
			section = "outline";
			continue;
		}

		if (section === "threads") {
			const item = THREAD_ITEM_RE.exec(line);
			if (!item) continue;
			const thread: Thread = {
				id: Number(item[1]),
				name: item[2].trim(),
				detail: "",
				color: "",
			};
			const detail: string[] = [];
			for (const child of takeChildren()) {
				const color = COLOR_RE.exec(child);
				if (color) thread.color = color[1];
				else detail.push(child);
			}
			thread.detail = detail.join("\n");
			doc.threads.push(thread);
			continue;
		}

		if (section !== "outline") continue;

		const item = ITEM_RE.exec(line);
		if (!item) {
			doc.nodes.push(keepRaw());
			continue;
		}

		const brk = BREAK_RE.exec(item[1]);
		if (brk) {
			// A break takes no children; anything indented under it is foreign.
			doc.nodes.push({ kind: brk[1] as Break["kind"], link: brk[2].trim() });
			continue;
		}
		if (item[1].startsWith("%%")) {
			// An unrecognised marker — not a chunk titled "%%…%%".
			doc.nodes.push(keepRaw());
			continue;
		}

		const chunk: Chunk = { kind: "chunk", title: item[1].trim(), body: "", threads: [] };
		const body: string[] = [];
		for (const child of takeChildren()) {
			if (THREAD_MARK_RE.test(child)) {
				let match: RegExpExecArray | null;
				const ids = new RegExp(THREAD_ID_RE.source, "g");
				while ((match = ids.exec(child)) !== null) {
					const id = Number(match[1]);
					if (!chunk.threads.includes(id)) chunk.threads.push(id);
				}
			} else {
				body.push(child);
			}
		}
		chunk.body = body.join("\n");
		doc.nodes.push(chunk);
	}

	if (doc.threads.length === 0) doc.threads = emptyDoc().threads;
	return doc;
}

/** The canonical form. Every write goes through here. */
export function serialize(doc: Doc): string {
	const out: string[] = [`# Title: ${doc.title}`, "", "## Threads"];

	for (const thread of doc.threads) {
		out.push(`${thread.id}. ${thread.name}`);
		for (const line of thread.detail.split("\n")) {
			if (line.trim() !== "") out.push(`\t- ${line.trim()}`);
		}
		if (thread.color) out.push(`\t- %%color:${thread.color}%%`);
	}

	out.push("", "## Outline");
	for (const node of doc.nodes) {
		if (node.kind === "unparsed") {
			out.push(...node.raw);
		} else if (node.kind === "chunk") {
			out.push(`- ${node.title}`);
			for (const line of node.body.split("\n")) {
				if (line.trim() !== "") out.push(`\t- ${line.trim()}`);
			}
			if (node.threads.length > 0) {
				const marks = node.threads.map((id) => `thread:${id}`).join(", ");
				out.push(`\t- %%${marks}%%`);
			}
		} else {
			out.push(`- %%${node.kind}:[[${node.link}]]%%`);
		}
	}

	return out.join("\n") + "\n";
}

/** The next unused thread id. Ids are never reused, so this only grows. */
export function nextThreadId(doc: Doc): number {
	return doc.threads.reduce((max, thread) => Math.max(max, thread.id), 0) + 1;
}

/** How many chunks carry `id` — thread deletion is blocked while this is > 0. */
export function threadUsage(doc: Doc, id: number): number {
	return doc.nodes.filter((n) => n.kind === "chunk" && n.threads.includes(id)).length;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface PlacedChunk {
	node: Chunk;
	/** Index into `doc.nodes`, the identity used by every edit. */
	index: number;
	row: number;
	/** Leftmost column the card occupies. */
	col: number;
	/** Columns spanned — more than 1 only for contiguous multi-thread chunks. */
	span: number;
	/** Columns a dotted line reaches to, when the threads aren't adjacent. */
	reach: number[];
	/** True when the chunk carries no thread this document defines. */
	orphan: boolean;
}

export interface PlacedBreak {
	node: Break;
	index: number;
	row: number;
}

export interface Layout {
	columns: Thread[];
	chunks: PlacedChunk[];
	breaks: PlacedBreak[];
	/** Chunks carrying each thread, in outline order — the dotted-line chains. */
	chains: Map<number, PlacedChunk[]>;
	rows: number;
}

/**
 * Places every node on the grid: columns are threads, and a chunk's row is its
 * ordinal within its own thread. Row numbering restarts below every break, so
 * the first chunk of each thread in a chapter sits on one line.
 */
export function layout(doc: Doc): Layout {
	const columns = doc.threads;
	const colOf = new Map(columns.map((thread, index) => [thread.id, index]));
	const chunks: PlacedChunk[] = [];
	const breaks: PlacedBreak[] = [];

	// The first row below the last break, and each thread's next free row.
	let floor = 0;
	let next = new Map<number, number>();
	const nextFor = (id: number) => next.get(id) ?? floor;
	const highest = () => Math.max(floor, ...Array.from(next.values()));

	doc.nodes.forEach((node, index) => {
		if (node.kind === "unparsed") return;

		if (node.kind !== "chunk") {
			const row = highest();
			breaks.push({ node, index, row });
			floor = row + 1;
			next = new Map();
			return;
		}

		const cols = node.threads
			.map((id) => colOf.get(id))
			.filter((col): col is number => col !== undefined)
			.sort((a, b) => a - b);

		if (cols.length === 0) {
			// Every thread id is stale: badge it across the full width (Q3).
			const row = highest();
			chunks.push({
				node,
				index,
				row,
				col: 0,
				span: Math.max(1, columns.length),
				reach: [],
				orphan: true,
			});
			floor = row + 1;
			next = new Map();
			return;
		}

		const row = Math.max(floor, ...node.threads.map(nextFor));
		const contiguous = cols[cols.length - 1] - cols[0] + 1 === cols.length;
		chunks.push({
			node,
			index,
			row,
			col: cols[0],
			span: contiguous ? cols.length : 1,
			reach: contiguous ? [] : cols.slice(1),
			orphan: false,
		});
		for (const id of node.threads) next.set(id, row + 1);
	});

	const chains = new Map<number, PlacedChunk[]>();
	for (const thread of columns) {
		chains.set(
			thread.id,
			chunks.filter((placed) => placed.node.threads.includes(thread.id))
		);
	}

	return { columns, chunks, breaks, chains, rows: highest() };
}
