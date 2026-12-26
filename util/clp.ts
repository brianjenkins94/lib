import { isEntry } from "@brianjenkins94/util/env";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// (from its record's place in the archive down: `[2, "values", 40, "name"]`)
export type Path = (string | number)[];

export interface Hit { "path": Path; "value": string }

export interface Archive {
	// (each without the fields named, whose columns aren't opened)
	"records": (without?: string[]) => Promise<Json[]>;
	"read": (path: Path) => Promise<Json | undefined>;
	// (only what's kept under `key`, when one's given: `"value"`, or a list of them)
	"search": (matches: (text: string) => boolean, key?: string) => AsyncGenerator<Hit>;
}

// (one number: every one is it)
type Numbers = number | number[] | { "steps": number[] };

// (an object's kind is its keys, so records of the same keys share columns)
type Kind = "null" | "true" | "false" | "number" | "string" | "array" | string[];

interface Column { "kinds": [Kind, unknown?][]; "which"?: Numbers }

interface Items { "lengths": Numbers; "items": Column }

interface Wanted { "ids": ReadonlySet<number>; "key"?: string; "under"?: string }

// (a column, or a kind's part of one, read where it is: `find`'s hits are its own values' indexes and the path in each)
interface Opened {
	"value": (index: number, without?: string[]) => Json;
	"read": (index: number, path: Path) => Json | undefined;
	"find": (wanted: Wanted) => Generator<{ "index": number; "path": Path; "id": number }>;
}

function packNumbers(values: number[]): Numbers {
	if (values.length > 0 && values.every((value) => value === values[0])) {
		return values[0];
	}

	if (!values.every((value) => Number.isSafeInteger(value))) {
		return values;
	}

	const steps = values.map((value, index) => value - (values[index - 1] ?? 0));

	return steps.every((step) => Number.isSafeInteger(step)) && JSON.stringify(steps).length < JSON.stringify(values).length
		? { "steps": steps }
		: values;
}

function unpackNumbers(packed: Numbers, count: number): number[] {
	if (typeof packed === "number") {
		return Array.from({ "length": count }, () => packed);
	}

	if (Array.isArray(packed)) {
		return packed;
	}

	let at = 0;

	return packed.steps.map(function(step) {
		at += step;

		return at;
	});
}

function kindOf(value: Json): Kind {
	if (value === null || typeof value === "boolean") {
		return String(value) as Kind;
	}

	if (Array.isArray(value)) {
		return "array";
	}

	return typeof value === "object"
		? Object.keys(value).filter((key) => value[key] !== undefined)
		: typeof value as Kind;
}

function packColumn(values: Json[], idOf: (text: string) => number): Column {
	const kinds = new Map<string, { "kind": Kind; "values": Json[]; "index": number }>();
	const which = values.map((value) => {
		const kind = kindOf(value);
		const key = typeof kind === "string"
			? kind
			: JSON.stringify(kind);
		let known = kinds.get(key);

		if (known === undefined) {
			known = { "kind": kind, "values": [], "index": kinds.size };
			kinds.set(key, known);
		}

		known.values.push(value);

		return known.index;
	});

	return {
		"kinds": [
			...kinds.values()
		].map(({ kind, "values": alike }) => {
			if (Array.isArray(kind)) {
				return [
					kind,
					kind.map((key) => packColumn(alike.map((value) => value[key]), idOf))
				];
			}

			switch (kind) {
				case "number":
					return [
						kind,
						packNumbers(alike as number[])
					];
				case "string":
					return [
						kind,
						packNumbers((alike as string[]).map(idOf))
					];
				case "array":
					return [
						kind,
						{
							"lengths": packNumbers((alike as Json[][]).map((items) => items.length)),
							"items": packColumn((alike as Json[][]).flat(), idOf)
						}
					];
				default:
					return [kind];
			}
		}),
		...kinds.size > 1
			? {
					"which": packNumbers(which)
				}
			: {}
	};
}

function once<T>(make: () => T): () => T {
	let made: { "value": T } | undefined;

	return () => (made ??= {
		"value": make()
	}).value;
}

function openPlain(value: (index: number) => Json): Opened {
	return {
		"value": value,
		"read": (index, path) => (path.length === 0
			? value(index)
			: undefined),
		"find": function *() {}
	};
}

function openStrings(packed: Numbers, count: number, strings: string[]): Opened {
	const ids = unpackNumbers(packed, count);

	return {
		...openPlain((index) => strings[ids[index]]),
		"find": function *({ "ids": matching, key, under }) {
			if (key !== under && key !== undefined) {
				return;
			}

			for (const [index, id] of ids.entries()) {
				if (matching.has(id)) {
					yield { "index": index, "path": [], "id": id };
				}
			}
		}
	};
}

function openObjects(keys: string[], packed: Column[], count: number, strings: string[]): Opened {
	const columns = packed.map((column) => once(() => openColumn(column, count, strings)));
	const value = (index: number, without: string[] = []): Json => Object.fromEntries(keys.flatMap((key, at) => (without.includes(key)
		? []
		: [
				[
					key,
					columns[at]().value(index)
				]
			])));

	return {
		"value": value,
		"read": (index, [key, ...rest]) => (key === undefined
			? value(index)
			: columns[keys.indexOf(key as string)]?.().read(index, rest)),
		"find": function *(wanted) {
			for (const [at, column] of columns.entries()) {
				for (const hit of column().find({ ...wanted, "under": keys[at] })) {
					yield {
						...hit,
						"path": [keys[at], ...hit.path]
					};
				}
			}
		}
	};
}

function openArrays({ "lengths": packed, items }: Items, count: number, strings: string[]): Opened {
	const starts = [0];

	for (const length of unpackNumbers(packed, count)) {
		starts.push(starts.at(-1) + length);
	}

	const opened = once(() => openColumn(items, starts.at(-1), strings));
	const value = (index: number): Json => Array.from({ "length": starts[index + 1] - starts[index] }, (_, at) => opened().value(starts[index] + at));
	const arrayHolding = (item: number): number => {
		let low = 0;
		let high = count - 1;

		while (low < high) {
			const middle = Math.ceil((low + high) / 2);

			if (starts[middle] <= item) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}

		return low;
	};

	return {
		"value": value,
		"read": (index, [at, ...rest]) => {
			if (at === undefined) {
				return value(index);
			}

			return typeof at === "number" && at >= 0 && at < starts[index + 1] - starts[index]
				? opened().read(starts[index] + at, rest)
				: undefined;
		},
		"find": function *(wanted) {
			for (const hit of opened().find(wanted)) {
				const index = arrayHolding(hit.index);

				yield {
					...hit,
					"index": index,
					"path": [hit.index - starts[index], ...hit.path]
				};
			}
		}
	};
}

function openKind(kind: Kind, packed: unknown, count: number, strings: string[]): Opened {
	if (Array.isArray(kind)) {
		return openObjects(kind, packed as Column[], count, strings);
	}

	switch (kind) {
		case "number": {
			const numbers = unpackNumbers(packed as Numbers, count);

			return openPlain((index) => numbers[index]);
		}

		case "string":
			return openStrings(packed as Numbers, count, strings);
		case "array":
			return openArrays(packed as Items, count, strings);
		default: {
			const value = JSON.parse(kind) as null | boolean;

			return openPlain(() => value);
		}
	}
}

function openColumn({ kinds, which }: Column, count: number, strings: string[]): Opened {
	if (which === undefined) {
		return kinds.length === 0
			? openPlain(() => null)
			: openKind(kinds[0][0], kinds[0][1], count, strings);
	}

	const order = unpackNumbers(which, count);
	const places: number[][] = kinds.map(() => []);
	const nth = order.map((kind, index) => places[kind].push(index) - 1);
	const parts = kinds.map(([kind, packed], at) => once(() => openKind(kind, packed, places[at].length, strings)));

	return {
		"value": (index, without) => parts[order[index]]().value(nth[index], without),
		"read": (index, path) => parts[order[index]]?.().read(nth[index], path),
		"find": function *(wanted) {
			for (const [at, part] of parts.entries()) {
				for (const hit of part().find(wanted)) {
					yield { ...hit, "index": places[at][hit.index] };
				}
			}
		}
	};
}

async function zip(value: unknown): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await new Response(new Blob([
		JSON.stringify(value)
	]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

async function unzip(bytes: Uint8Array<ArrayBuffer>): Promise<unknown> {
	return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

// (the strings' length, the strings, then the columns: a search opens the columns only when a string matches)
const LENGTH = 4;

export async function compact(rows: readonly unknown[]): Promise<Uint8Array<ArrayBuffer>> {
	const ids = new Map<string, number>();
	const column = packColumn(rows as Json[], (text) => {
		let id = ids.get(text);

		if (id === undefined) {
			id = ids.size;
			ids.set(text, id);
		}

		return id;
	});
	const strings = await zip([
		...ids.keys()
	]);
	const columns = await zip({ "rows": rows.length, "column": column });
	const bytes = new Uint8Array(LENGTH + strings.length + columns.length);

	new DataView(bytes.buffer).setUint32(0, strings.length);
	bytes.set(strings, LENGTH);
	bytes.set(columns, LENGTH + strings.length);

	return bytes;
}

function columnsAt(bytes: Uint8Array<ArrayBuffer>): number {
	return LENGTH + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
}

export async function open(bytes: Uint8Array<ArrayBuffer>): Promise<Archive> {
	const strings = await unzip(bytes.subarray(LENGTH, columnsAt(bytes))) as string[];
	const opened = once(async () => {
		const { rows, column } = await unzip(bytes.subarray(columnsAt(bytes))) as { "rows": number; "column": Column };

		return {
			"rows": rows,
			"column": openColumn(column, rows, strings)
		};
	});

	return {
		"records": async (without) => {
			const { rows, column } = await opened();

			return Array.from({ "length": rows }, (_, row) => column.value(row, without));
		},
		"read": async ([row, ...path]) => {
			const { rows, column } = await opened();

			return typeof row === "number" && row >= 0 && row < rows
				? column.read(row, path)
				: undefined;
		},
		"search": async function *(matches, key) {
			const matching = new Set<number>();

			for (const [id, text] of strings.entries()) {
				if (matches(text)) {
					matching.add(id);
				}
			}

			if (matching.size === 0) {
				return;
			}

			for (const { index, path, id } of (await opened()).column.find({ "ids": matching, "key": key })) {
				yield {
					"path": [index, ...path],
					"value": strings[id]
				};
			}
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const text = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");

	const odd: unknown[] = [
		{
			"level": "info",
			"at": 1798297589406,
			"request": { "version": 2 }
		},
		{
			"at": 1798297589407,
			"level": "info",
			"request": { "version": 2 }
		},
		{
			"level": "info",
			"at": 1798297589408,
			"request": {
				"tags": [
					"a",
					"b",
					["c", null]
				],
				"steps": [
					{ "line": 3 },
					{ "line": 1, "name": "x" }
				]
			}
		},
		"a line of its own",
		{ "level": null, "at": 1.5e300, "request": [] },
		{ "level": true, "at": -0.25, "request": {} },
		JSON.parse("{ \"__proto__\": { \"polluted\": \"no\" }, \"\": \"\" }"),
		[],
		false,
		{
			"level": "info",
			"at": 1798297589409,
			"request": { "version": 2 }
		}
	];

	const strings = (value: unknown, path: Path = []): Hit[] => {
		if (typeof value === "string") {
			return [
				{ "path": path, "value": value }
			];
		}

		return value === null || typeof value !== "object"
			? []
			: Object.entries(value).flatMap(([key, item]) => strings(item, [
					...path,
					Array.isArray(value)
						? Number(key)
						: key
				]));
	};

	const found = async (archive: Archive, matches: (text: string) => boolean, key?: string): Promise<Hit[]> => {
		const hits: Hit[] = [];

		for await (const hit of archive.search(matches, key)) {
			hits.push(hit);
		}

		return hits;
	};

	const inOrder = (hits: Hit[]) => hits.map((hit) => JSON.stringify(hit)).toSorted();
	const archive = await open(await compact(odd));

	assert.equal(text(await archive.records()), text(odd), "records come back as they were, in their order, their keys in theirs");
	assert.deepEqual(await (await open(await compact([]))).records(), []);
	assert.deepEqual((await archive.records(["request", "at"])).slice(0, 4), [
		{ "level": "info" },
		{ "level": "info" },
		{ "level": "info" },
		"a line of its own"
	], "a record comes back without the fields left out");
	assert.deepEqual(inOrder(await found(archive, () => true)), inOrder(strings(odd)), "each string is found where it is");

	for (const { path, value } of strings(odd)) {
		assert.equal(await archive.read(path), value);
	}

	assert.deepEqual(await archive.read([2, "request", "steps", 1]), { "line": 1, "name": "x" });

	for (const nowhere of [
		[99],
		[0, "request", "steps"],
		[2, "request", "tags", 9],
		[0, "level", "x"]
	]) {
		assert.equal(await archive.read(nowhere), undefined);
	}

	const runs = Array.from({ "length": 8 }, (_, run) => ({
		"id": `run ${run}`,
		"values": Array.from({ "length": 3000 }, (_, turn) => ({
			"line": 4 + turn % 3,
			"name": ["total", "row", "index"][turn % 3],
			"at": [120 + turn % 3 * 40, 131 + turn % 3 * 40],
			"turns": [
				Math.floor(turn / 3)
			],
			"value": String(turn * (run + 7) % 1009)
		}))
	}));
	const kept = await compact(runs);

	assert.deepEqual(await (await open(kept)).records(), runs);

	const { "length": zipped } = new Uint8Array(await new Response(new Blob([
		text(runs)
	]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());

	assert.ok(kept.length < zipped * 0.75, `kept smaller than zipped lines are: ${kept.length} bytes, and ${zipped}`);

	const values = strings(runs).filter((each) => each.value === "1008");

	assert.ok(values.length > 0);
	assert.deepEqual(inOrder(await found(await open(kept), (string) => string === "1008")), inOrder(values));

	assert.deepEqual(await found(archive, (string) => string === "c" || string === "info", "tags"), [
		{
			"path": [2, "request", "tags", 2, 0],
			"value": "c"
		}
	], "only under the key asked for");

	const unreadable = kept.slice();

	unreadable.fill(0, columnsAt(unreadable));
	assert.deepEqual(await found(await open(unreadable), (string) => string === "nowhere"), [], "what isn't there is answered from the strings alone");
}
