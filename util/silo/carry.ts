import { isEntry } from "@brianjenkins94/util/env";

// Where a span is in one version of its file: `line:column-line:column`, each from 1, the end just past its last
// character. Kept beside its id, on the file's blob id, a span's place is exact in that version, and a reader carries it
// to another version by a line diff (carrier) rather than parsing either (D-10).

// (where each line of `source` starts)
function lineStarts(source: string) {
	const starts = [0];

	for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) {
		starts.push(index + 1);
	}

	return starts;
}

// A function from a span's offsets in `source` to its place there.
export function placer(source: string) {
	const starts = lineStarts(source);

	function lineColumn(offset: number) {
		const line = starts.findLastIndex((start) => start <= offset);

		return `${line + 1}:${offset - starts[line] + 1}`;
	}

	return (start: number, end: number) => `${lineColumn(start)}-${lineColumn(end)}`;
}

// A function from a span's place in `source` to its offsets there.
export function offsetsOf(source: string) {
	const starts = lineStarts(source);

	return function(place: string) {
		const [first, firstColumn, last, lastColumn] = place.split(/[:-]/u).map(Number);

		return {
			"start": starts[first - 1] + firstColumn - 1,
			"end": starts[last - 1] + lastColumn - 1
		};
	};
}

// (a line as the diff compares it: a checkout on Windows can end it with a carriage return)
const linesOf = (source: string) => source.split("\n").map((line) => line.replace(/\r$/u, ""));

// (which diagonal a step of `depth` came down to `diagonal` from, in Myers' search: `reached` is how far along each
// diagonal the step before got, `offset` where diagonal 0 is in it)
function cameFrom(reached: Int32Array, offset: number, depth: number, diagonal: number) {
	return diagonal === -depth || (diagonal !== depth && reached[offset + diagonal - 1] < reached[offset + diagonal + 1])
		? diagonal + 1
		: diagonal - 1;
}

// How far along each diagonal each step of Myers' search got, until one reaches both ends: what the walk back reads.
function searched(one: string[], other: string[], offset: number): Int32Array[] {
	const trace: Int32Array[] = [];
	const furthest = new Int32Array(2 * offset + 1);
	let found = false;

	for (let depth = 0; !found && depth <= one.length + other.length; depth += 1) {
		trace.push(furthest.slice());

		for (let diagonal = -depth; !found && diagonal <= depth; diagonal += 2) {
			let x = cameFrom(furthest, offset, depth, diagonal) === diagonal + 1
				? furthest[offset + diagonal + 1]
				: furthest[offset + diagonal - 1] + 1;
			let y = x - diagonal;

			while (x < one.length && y < other.length && one[x] === other[y]) {
				x += 1;
				y += 1;
			}

			furthest[offset + diagonal] = x;
			found = x >= one.length && y >= other.length;
		}
	}

	return trace;
}

// Each line of `from` that `to` keeps, by its index in `to`, else -1: the lines Myers' diff finds in common, so a kept
// line moves by as many lines as were added and taken out above it.
function kept(from: string[], to: string[]): Int32Array {
	const at = new Int32Array(from.length).fill(-1);
	let first = 0;
	let fromEnd = from.length;
	let toEnd = to.length;

	while (first < fromEnd && first < toEnd && from[first] === to[first]) {
		at[first] = first;
		first += 1;
	}

	while (fromEnd > first && toEnd > first && from[fromEnd - 1] === to[toEnd - 1]) {
		fromEnd -= 1;
		toEnd -= 1;
		at[fromEnd] = toEnd;
	}

	const one = from.slice(first, fromEnd);
	const other = to.slice(first, toEnd);
	const offset = one.length + other.length + 1;
	const trace = searched(one, other, offset);
	let x = one.length;
	let y = other.length;

	// (back from the end, each step's run of common lines)
	for (let depth = trace.length - 1; depth >= 0; depth -= 1) {
		const before = depth === 0
			? 0
			: cameFrom(trace[depth], offset, depth, x - y);
		const beforeX = depth === 0
			? 0
			: trace[depth][offset + before];

		while (x > beforeX && y > beforeX - before) {
			x -= 1;
			y -= 1;
			at[first + x] = first + y;
		}

		x = beforeX;
		y = beforeX - before;
	}

	return at;
}

// A function from a span's place in `from` to its place in `to`, or undefined where any of its lines changed, as its
// code then did.
export function carrier(from: string, to: string) {
	const at = kept(linesOf(from), linesOf(to));

	return function(place: string): string | undefined {
		const [first, firstColumn, last, lastColumn] = place.split(/[:-]/u).map(Number);

		for (let line = first; line <= last; line += 1) {
			if (at[line - 1] === undefined || at[line - 1] === -1 || at[line - 1] !== at[first - 1] + line - first) {
				return undefined;
			}
		}

		return `${at[first - 1] + 1}:${firstColumn}-${at[last - 1] + 1}:${lastColumn}`;
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const from = [
		"class Hash {",
		"\tupdate(data) {",
		"\t\tthis.data.push(data);",
		"\t\treturn this;",
		"\t}",
		"}",
		"class Hmac {",
		"\tupdate(data) {",
		"\t\tthis.data.push(data);",
		"\t\treturn this;",
		"\t}",
		"}"
	].join("\n");
	const placed = placer(from);
	const second = from.indexOf("this.data.push", from.indexOf("Hmac"));

	assert.equal(placed(second, second + "this.data.push(data);".length), "9:3-9:24");
	assert.deepEqual(offsetsOf(from)("9:3-9:24"), { "start": second, "end": second + "this.data.push(data);".length });

	// A span moves with what's added above it, and code repeated elsewhere in the file stays where it was: the second
	// update's push, not the first's.
	const to = "import x from \"x\";\n\n" + from.replace("class Hash {", "class Hash extends Fed {");

	assert.equal(carrier(from, to)("9:3-9:24"), "11:3-11:24");
	assert.equal(carrier(from, to)("2:2-5:3"), "4:2-7:3");

	// One whose lines changed is dropped: its code isn't what ran.
	assert.equal(carrier(from, to)("1:1-6:2"), undefined);
	assert.equal(carrier(from, from.replace("\t\treturn this;\n\t}\n}\nclass Hmac", "\t\treturn null;\n\t}\n}\nclass Hmac"))("2:2-5:3"), undefined);

	// A line taken out from inside a span drops it, and a checkout's carriage returns change nothing.
	assert.equal(carrier(from, from.replace("\t\tthis.data.push(data);\n", ""))("2:2-5:3"), undefined);
	assert.equal(carrier(from, from.replaceAll("\n", "\r\n"))("8:2-11:3"), "8:2-11:3");

	// The lines kept are the same lines, in order, and as many as any diff could keep (the longest common subsequence).
	for (let trial = 0; trial < 300; trial += 1) {
		const random = (length: number) => Array.from({ "length": length }, () => "abcd"[Math.floor(Math.random() * 4)]);
		const one = random(Math.floor(Math.random() * 12));
		const other = random(Math.floor(Math.random() * 12));
		const at = kept(one, other);
		const pairs = [...at].flatMap((there, here) => (there === -1
			? []
			: [
					[here, there]
				]));
		const longest = Array.from({ "length": one.length + 1 }, () => Array.from({ "length": other.length + 1 }, () => 0));

		for (let here = 1; here <= one.length; here += 1) {
			for (let there = 1; there <= other.length; there += 1) {
				longest[here][there] = one[here - 1] === other[there - 1]
					? longest[here - 1][there - 1] + 1
					: Math.max(longest[here - 1][there], longest[here][there - 1]);
			}
		}

		assert.ok(pairs.every(([here, there], index) => one[here] === other[there] && (index === 0 || there > pairs[index - 1][1])), `${one.join("")} → ${other.join("")}`);
		assert.equal(pairs.length, longest[one.length][other.length], `${one.join("")} → ${other.join("")}`);
	}

	// A large file with a few edits carries in well under a second.
	const big = Array.from({ "length": 5000 }, (_, index) => `line ${String(index)};`).join("\n");
	const edited = big.replace("line 100;", "line 100; // changed").replace("line 4000;\n", "");
	const started = performance.now();

	assert.equal(carrier(big, edited)("3001:1-3001:11"), "3001:1-3001:11");
	assert.equal(carrier(big, edited)("4500:1-4500:11"), "4499:1-4499:11");
	assert.ok(performance.now() - started < 1000);
}
