import { isEntry } from "@brianjenkins94/util/env";

export type TestRuns = (number | [number, number])[];

export interface ReachRecord {
	"version": 3;
	"at": string;
	// (each test with when the run that reached it ended, where it's known: a reader of several people's takes the latest)
	"tests": { "file": string; "name": string; "at"?: string }[];
	"files": Record<string, Record<string, TestRuns>>;
}

export interface TestReach { "file": string; "name": string; "at"?: string; "ran": Record<string, number[]> }

function runsOf(indices: number[]): TestRuns {
	const runs: TestRuns = [];

	for (const index of [...new Set(indices)].toSorted((one, other) => one - other)) {
		const last = runs.at(-1);
		const end = Array.isArray(last) ? last[1] : last;

		if (end !== undefined && index === end + 1) {
			runs[runs.length - 1] = [Array.isArray(last) ? last[0] : end, index];
		} else {
			runs.push(index);
		}
	}

	return runs;
}

export function testsIn(runs: TestRuns): number[] {
	return runs.flatMap((run) => (Array.isArray(run) ? Array.from({ "length": run[1] - run[0] + 1 }, (_, offset) => run[0] + offset) : [run]));
}

export function reachRecord(tests: TestReach[], at: string): ReachRecord {
	const sorted = tests.toSorted((one, other) => one.file.localeCompare(other.file) || one.name.localeCompare(other.name));
	const files: Record<string, Map<number, number[]>> = {};

	for (const [index, test] of sorted.entries()) {
		for (const [file, lines] of Object.entries(test.ran)) {
			files[file] ??= new Map();

			for (const line of lines) {
				files[file].set(line, [...files[file].get(line) ?? [], index]);
			}
		}
	}

	return {
		"version": 3,
		"at": at,
		"tests": sorted.map(({ file, name, "at": ended }) => ({
			"file": file,
			"name": name,
			...ended === undefined
				? {}
				: { "at": ended }
		})),
		"files": Object.fromEntries(Object.entries(files).toSorted(([one], [other]) => one.localeCompare(other)).map(([file, lines]) => [file, Object.fromEntries([...lines].toSorted(([one], [other]) => one - other).map(([line, ran]) => [String(line), runsOf(ran)]))]))
	};
}

export function testsOf(record: ReachRecord): TestReach[] {
	const tests = record.tests.map((test) => ({ ...test, "ran": {} as Record<string, number[]> }));

	for (const [file, lines] of Object.entries(record.files)) {
		for (const [line, runs] of Object.entries(lines)) {
			for (const index of testsIn(runs)) {
				(tests[index].ran[file] ??= []).push(Number(line));
			}
		}
	}

	return tests;
}

export function parseReach(text: string): ReachRecord | undefined {
	const record = JSON.parse(text) as { "version"?: unknown };

	return record.version === 3 ? record as ReachRecord : undefined;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const tests = [
		{ "file": "src/tabs.test.ts", "name": "Tabs › opens a file beside", "ran": { "src/tabs.ts": [0, 1, 4] } },
		{ "file": "src/find.test.ts", "name": "Find › finds", "ran": { "src/find.ts": [2], "src/tabs.ts": [1] } },
		{ "file": "src/find.test.ts", "name": "Find › replaces", "ran": { "src/tabs.ts": [1] } }
	];
	const record = reachRecord(tests, "2026-12-03T10:00:00.000Z");

	// Tests sorted by file then name, each line naming the tests that ran it, neighbours as a run.
	assert.deepEqual(record.tests.map((test) => test.name), ["Find › finds", "Find › replaces", "Tabs › opens a file beside"]);
	assert.deepEqual(record.files["src/tabs.ts"], { "0": [2], "1": [[0, 2]], "4": [2] });

	// What's written reads back as each test's lines.
	assert.deepEqual(testsOf(parseReach(JSON.stringify(record))!).find((test) => test.name === "Tabs › opens a file beside")!.ran, { "src/tabs.ts": [0, 1, 4] });

	// A test keeps when it ran.
	const ran = { ...tests[0], "at": "2026-12-04T10:00:00.000Z" };

	assert.equal(testsOf(reachRecord([ran], ran.at))[0].at, ran.at);

	// A record of another version isn't read as this one.
	assert.equal(parseReach(JSON.stringify({ "version": 2, "tests": [] })), undefined);
}
