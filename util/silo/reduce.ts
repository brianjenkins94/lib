import type { Logger } from "@brianjenkins94/util/logger";
import type { Effect, Observation, Reacher, RunEnvelope, StableObservation } from "./evidence.js";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { environmentKey, parseEvidence, parseReachers, parseRuns, RUN_FLOORS, stableOf, storedRuns } from "./evidence.js";
import { digest } from "./graph.js";
import { LOCAL_DIR, localReachersPathFor, localTimesDir, runsPath, runtimeOf, sharedEvidenceDir, SILO_DIR } from "./layout.js";
import { siloPaths } from "./paths.js";
import { keptRuns, packRuns } from "./runs.js";

// A measurement's newest readings are kept on the machine, this many; each weighs half as much every MEASURE_HALF_LIFE
// after it.
export const MOST_READINGS = 20;

const MEASURE_HALF_LIFE = 5;

// (fewer say too little of a measurement to share)
const FEWEST_READINGS = 3;

// (what a run says of itself that stays on the machine: what it saw, and whether that's been folded into evidence)
const UNSHARED = ["saw", "folded"];

export interface Statistics { "mean": number; "median": number; "sd": number }

// What's shared of a measurement, in ms: a program's runs, with how many ended cleanly; one of its tests; or a
// function's own time in it. `runs` is how many readings it rested on when it was written.
export interface Measured extends Statistics { "program": string; "test"?: string; "file"?: string; "function"?: string; "runs": number; "clean"?: number }

// A function's own time in each of a program's latest runs, oldest first, as this machine keeps it.
export interface Timed { "file": string; "function": string; "readings": number[] }

// What's shared of one person's evidence in one runtime: a folder of it, .silo/evidence/<user>/<runtime>/.
export interface Shared {
	"reachers": Reacher[];
	"files": Record<string, StableObservation[]>;
	"groups": Record<string, string[]>;
	"measured": Measured[];
}

type Keyed = Map<string, StableObservation>;

type ReachedLine = Extract<StableObservation, { "kind": "reached" }>;

interface Source { "reachers": Map<string, Reacher>; "files": Map<string, Keyed> }

const spanKey = (each: { "kind": string; "span": string }): string => each.kind + " " + each.span;

function measuredKey(each: Measured): string {
	return [
		each.program,
		each.test,
		each.file,
		each.function
	].map((part) => part ?? "").join("\0");
}

function keyed(observations: StableObservation[]): Keyed {
	return new Map(observations.map((each) => [
		spanKey(each),
		each
	]));
}

function sorted(values: Iterable<string>): string[] {
	return [
		...new Set(values)
	].toSorted();
}

function jsonLines(text: string): Record<string, unknown>[] {
	return text.split("\n").flatMap(function(line) {
		try {
			const value = JSON.parse(line) as Record<string, unknown> | null;

			return typeof value === "object" && value !== null
				? [value]
				: [];
		} catch {
			return [];
		}
	});
}

export function statisticsOf(readings: number[]): Statistics {
	const weights = readings.map((_, index) => 2 ** (-(readings.length - 1 - index) / MEASURE_HALF_LIFE));
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	const mean = readings.reduce((sum, reading, index) => sum + reading * weights[index], 0) / total;
	const sd = Math.sqrt(readings.reduce((sum, reading, index) => sum + weights[index] * (reading - mean) ** 2, 0) / total);
	let median = 0;
	let passed = 0;

	for (const [reading, weight] of readings.map((each, index) => [each, weights[index]]).toSorted(([one], [other]) => one - other)) {
		median = reading;
		passed += weight;

		if (passed >= total / 2) {
			break;
		}
	}

	const rounded = (value: number): number => Number(value.toPrecision(3));

	return {
		"mean": rounded(mean),
		"median": rounded(median),
		"sd": rounded(sd)
	};
}

const floorOf = (runs: number): number => RUN_FLOORS.findLast((floor) => runs >= floor) ?? 0;

// What's shared of a measurement now: what was before, unless its median moved by more than it varies, it rests on
// enough more runs, or a program that always ended cleanly didn't (or does again). No two times are the same, so a line
// written each time would change at every commit.
function heldOr(before: Measured | undefined, now: Measured): Measured {
	if (before === undefined) {
		return now;
	}

	const moved = Math.abs(now.median - before.median) > Math.max(before.sd, before.median * 0.05, 0.5)
		|| floorOf(now.runs) > floorOf(before.runs)
		|| (now.clean === now.runs) !== (before.clean === before.runs);

	return moved
		? now
		: before;
}

// One run's own time in each function of a program, put on its latest readings: one it didn't sample took none.
export function foldTimed(known: Timed[], now: { "file": string; "function": string; "ms": number }[]): Timed[] {
	const key = (each: { "file": string; "function": string }): string => each.file + "\0" + each.function;
	const before = Math.max(0, ...known.map((each) => each.readings.length));
	const readings = new Map(known.map((each) => [
		key(each),
		each.readings
	]));
	const ms = new Map<string, number>();

	for (const each of now) {
		ms.set(key(each), (ms.get(key(each)) ?? 0) + each.ms);
	}

	return [
		...new Map([
			...known,
			...now
		].map((each) => [
			key(each),
			each
		])).values()
	].map((each) => ({
		"file": each.file,
		"function": each.function,
		"readings": [
			...readings.get(key(each)) ?? Array.from({ "length": before }, () => 0),
			Number((ms.get(key(each)) ?? 0).toPrecision(3))
		].slice(-MOST_READINGS)
	})).filter((each) => each.readings.some((reading) => reading > 0));
}

export function parseTimed(text: string): Timed[] {
	return jsonLines(text).filter((line) => typeof line["file"] === "string" && typeof line["function"] === "string" && Array.isArray(line["readings"])) as unknown as Timed[];
}

export function timedText(timed: Timed[]): string {
	return timed.toSorted((one, other) => one.file.localeCompare(other.file) || one.function.localeCompare(other.function)).map((each) => JSON.stringify(each) + "\n").join("");
}

// (a statement as two lines have it: reached by both's tests)
function bothReached(one: ReachedLine, other: ReachedLine): ReachedLine {
	const by = sorted([
		...one.by ?? [],
		...other.by ?? []
	]);

	return {
		...one,
		"runs": Math.max(one.runs, other.runs),
		...by.length === 0
			? {}
			: { "by": by }
	};
}

// What a line of a file's says: statements one list of tests reached, each where it was in the version they ran (`at`,
// in order), or what else was seen at a span.
function observationsIn(line: Record<string, unknown>, groups: Shared["groups"]): StableObservation[] {
	const { file, spans, group, at, ...rest } = line as { "file": string; "spans"?: string[]; "group"?: string; "at"?: string[] } & Omit<Partial<StableObservation>, "at">;

	if (spans === undefined) {
		return [
			{ ...rest, "key": "bablr1" } as StableObservation
		];
	}

	const by = groups[group ?? ""];

	return spans.map((span, index) => ({
		"ran": true,
		...rest,
		...typeof at?.[index] === "string"
			? { "at": at[index] }
			: {},
		"span": span,
		"key": "bablr1",
		"kind": "reached",
		...by === undefined
			? {}
			: { "by": by }
	} as ReachedLine));
}

// (each test with the files of the statements it reached)
function listFiles(reachers: Map<string, Reacher>, files: Record<string, Keyed>) {
	for (const [file, known] of Object.entries(files)) {
		for (const key of sorted([
			...known.values()
		].flatMap((each) => (each as ReachedLine).by ?? []))) {
			reachers.get(key)?.files.push(file);
		}
	}
}

// A folder's files, whatever each is called: a line says what it is. Two branches of one person's, merged by line, can
// both have a list, a test or a span: lists of one id add up, as a span's do, and a test's later run counts.
export function parseShared(texts: string[]): Shared {
	const groups: Record<string, string[]> = {};
	const reachers = new Map<string, Reacher>();
	const files: Record<string, Keyed> = {};
	const measured = new Map<string, Measured>();
	const lines = texts.flatMap(jsonLines);

	for (const line of lines) {
		if (typeof line["group"] === "string" && Array.isArray(line["by"])) {
			groups[line["group"]] = sorted([
				...groups[line["group"]] ?? [],
				...line["by"] as string[]
			]);
		} else if (typeof line["key"] === "string" && typeof line["at"] === "string") {
			const reacher = line as unknown as Reacher;

			if ((reachers.get(reacher.key)?.at ?? "") < reacher.at) {
				reachers.set(reacher.key, { ...reacher, "files": [] });
			}
		} else if (typeof line["program"] === "string" && typeof line["median"] === "number") {
			const each = line as unknown as Measured;

			measured.set(measuredKey(each), each);
		}
	}

	for (const line of lines.filter((each) => Array.isArray(each["spans"]) || typeof each["span"] === "string")) {
		const known = files[line["file"] as string] ?? new Map<string, StableObservation>();

		files[line["file"] as string] = known;

		for (const each of observationsIn(line, groups)) {
			const before = known.get(spanKey(each));

			known.set(spanKey(each), each.kind === "reached" && before?.kind === "reached"
				? bothReached(before, each)
				: each);
		}
	}

	listFiles(reachers, files);

	return {
		"reachers": [
			...reachers.values()
		],
		"files": Object.fromEntries(Object.entries(files).map(([file, known]) => [
			file,
			[
				...known.values()
			]
		])),
		"groups": groups,
		"measured": [
			...measured.values()
		]
	};
}

// The file a source file's evidence is in: one for each folder two deep, which in a monorepo is a package.
const packageOf = (file: string): string => file.split("/").slice(0, -1).slice(0, 2).join("-") || "root";

// Each distinct list of tests, by id. One keeps the id most of its spans were under (`before`), so a test more on a list
// changes the list's line and not every file it reached.
function groupsOf(files: Map<string, Keyed>, before: Shared): Map<string, string> {
	const was = new Map<string, string>();
	const idOf = new Map(Object.entries(before.groups).map(([id, by]) => [
		by.join(),
		id
	]));
	const lists = new Map<string, string[]>();

	for (const [file, known] of Object.entries(before.files)) {
		for (const each of known) {
			const id = each.kind === "reached" && each.by !== undefined
				? idOf.get(each.by.join())
				: undefined;

			if (id !== undefined) {
				was.set(file + " " + each.span, id);
			}
		}
	}

	for (const [file, known] of files) {
		for (const each of known.values()) {
			if (each.kind === "reached" && each.by !== undefined) {
				const list = lists.get(each.by.join()) ?? [];

				list.push(file + " " + each.span);
				lists.set(each.by.join(), list);
			}
		}
	}

	const taken = new Set<string>();
	const ids = new Map<string, string>();

	for (const [list, spans] of [...lists].toSorted(([one, its], [other, theirs]) => theirs.length - its.length || one.localeCompare(other))) {
		const votes = new Map<string, number>();

		for (const id of spans.map((span) => was.get(span)).filter((each) => each !== undefined && !taken.has(each))) {
			votes.set(id, (votes.get(id) ?? 0) + 1);
		}

		let id = [...votes].toSorted(([one, its], [other, theirs]) => theirs - its || one.localeCompare(other))[0]?.[0];

		for (let salt = ""; id === undefined || taken.has(id); salt += "#") {
			id = digest(list + salt).slice(0, 8);
		}

		taken.add(id);
		ids.set(list, id);
	}

	return ids;
}

function sharedTexts(reachers: Source["reachers"], files: Map<string, Keyed>, measured: Measured[], before: Shared): Record<string, string> {
	const ids = groupsOf(files, before);
	const named = new Set([
		...ids.keys()
	].flatMap((list) => list.split(",")));
	const texts: Record<string, string[]> = {};

	function put(name: string, lines: object[]) {
		if (lines.length > 0) {
			(texts[name] ??= []).push(...lines.map((line) => JSON.stringify(line)));
		}
	}

	put("runs", [
		...reachers.values()
	].filter(({ key }) => named.has(key)).toSorted((one, other) => one.key.localeCompare(other.key)).map(({ key, file, name, at }) => ({
		"key": key,
		"file": file,
		"name": name,
		"at": at
	})));
	put("groups", [...ids].toSorted(([, one], [, other]) => one.localeCompare(other)).map(([list, id]) => ({
		"group": id,
		"by": list.split(",")
	})));
	put("measured", measured.toSorted((one, other) => measuredKey(one).localeCompare(measuredKey(other))));

	for (const [file, known] of [...files].toSorted(([one], [other]) => one.localeCompare(other))) {
		const reached = new Map<string, { "line": object; "spans": [string, string | undefined][] }>();
		const rest: StableObservation[] = [];

		for (const each of known.values()) {
			if (each.kind === "reached") {
				const line = {
					"file": file,
					...each.by === undefined
						? {}
						: {
								"group": ids.get(each.by.join())
							},
					"runs": each.runs,
					...each.claim === undefined
						? {}
						: { "claim": each.claim },
					...each.ran
						? {}
						: { "ran": false },
					...each.version === undefined || each.at === undefined
						? {}
						: { "version": each.version }
				};
				const like = reached.get(JSON.stringify(line)) ?? { "line": line, "spans": [] };

				like.spans.push([
					each.span,
					each.version === undefined
						? undefined
						: each.at
				]);
				reached.set(JSON.stringify(line), like);
			} else {
				rest.push(each);
			}
		}

		put(packageOf(file), [...reached].toSorted(([one], [other]) => one.localeCompare(other)).map(function([, { line, spans }]) {
			const ordered = spans.toSorted(([one], [other]) => one.localeCompare(other));

			return {
				...line,
				"spans": ordered.map(([span]) => span),
				...ordered.some(([, at]) => at !== undefined)
					? {
							"at": ordered.map(([, at]) => at)
						}
					: {}
			};
		}));
		put(packageOf(file), rest.toSorted((one, other) => spanKey(one).localeCompare(spanKey(other))).map(({ key, ...each }) => ({ "file": file, ...each })));
	}

	return Object.fromEntries(Object.entries(texts).map(([name, lines]) => [name + ".jsonl", lines.join("\n") + "\n"]));
}

// Sources of one person's evidence in one runtime, newest first, as one. A test or way in counts as its latest run had
// it, in whichever source that's in. What else was seen at a span is the newest source's that saw it.
function folded(sources: Source[]): Source {
	const reachers: Source["reachers"] = new Map();
	const files: Source["files"] = new Map();
	const from = new Map<string, Source>();

	for (const source of sources) {
		for (const [key, reacher] of source.reachers) {
			if ((reachers.get(key)?.at ?? "") < reacher.at) {
				reachers.set(key, reacher);
				from.set(key, source);
			}
		}
	}

	for (const source of sources) {
		for (const [file, known] of source.files) {
			const all = files.get(file) ?? new Map<string, StableObservation>();

			files.set(file, all);

			for (const [key, each] of known) {
				const before = all.get(key);

				if (each.kind !== "reached") {
					all.set(key, before ?? each);
				} else {
					const { "by": listed = [], ...rest } = each;
					const now = listed.filter((test) => from.get(test) === source);

					// (a statement whose tests have all run since, and no longer reach it, isn't kept for them)
					if (before !== undefined || now.length > 0 || listed.length === 0) {
						const { "by": already = [], ...seen } = (before ?? rest) as ReachedLine;
						const by = sorted([
							...already,
							...now
						]);

						all.set(key, {
							...seen,
							...by.length === 0
								? {}
								: { "by": by }
						});
					}
				}
			}
		}
	}

	return { "reachers": reachers, "files": files };
}

function namesIn(folder: string, folders: boolean): string[] {
	return fs.existsSync(folder)
		? fs.readdirSync(folder).filter((name) => fs.statSync(path.join(folder, name)).isDirectory() === folders)
		: [];
}

// (the line files under a folder, at any depth, each by its path there without its extension)
function linesUnder(folder: string): string[] {
	return [
		...namesIn(folder, false).filter((name) => name.endsWith(".jsonl")).map((name) => name.slice(0, -".jsonl".length)),
		...namesIn(folder, true).flatMap((name) => linesUnder(path.join(folder, name)).map((each) => name + "/" + each))
	];
}

function readText(file: string): string {
	return fs.existsSync(file)
		? fs.readFileSync(file)
		: "";
}

async function write(file: string, text: string) {
	if (readText(file) !== text) {
		await fs.mkdir(path.dirname(file), { "recursive": true });
		await fs.writeFile(file, text);
	}
}

// Everyone's shared evidence: whose, in which runtime, and what.
export function loadShared(root: string): ({ "user": string; "runtime": string } & Shared)[] {
	const evidence = path.join(root, SILO_DIR, "evidence");

	return namesIn(evidence, true).flatMap((user) => namesIn(path.join(evidence, user), true).filter((name) => name === runtimeOf(name)).map((runtime) => ({
		"user": user,
		"runtime": runtime,
		...parseShared(namesIn(path.join(evidence, user, runtime), false).filter((name) => name.endsWith(".jsonl")).map((name) => readText(path.join(evidence, user, runtime, name))))
	})));
}

// This machine's own, by whose and in which environment, its engine's version included: every count behind what's shared.
export function loadLocal(root: string): { "user": string; "environment": string; "reachers": Reacher[]; "files": Record<string, Observation[]> }[] {
	const evidence = path.join(root, LOCAL_DIR, "evidence");

	return namesIn(evidence, true).flatMap((user) => namesIn(path.join(evidence, user), true).map((environment) => ({
		"user": user,
		"environment": environment,
		"reachers": parseReachers(readText(path.join(root, localReachersPathFor(user, environment)))),
		"files": Object.fromEntries(linesUnder(path.join(evidence, user, environment)).map((file) => [
			file,
			parseEvidence(readText(path.join(evidence, user, environment, file + ".jsonl")))
		]))
	})));
}

// A temporary folder is named at random, so each run's is another: they're one place. So is a package.
function placed(resource: string): string {
	return resource.replace(/^(\/tmp|\/private\/tmp|\/var\/folders|.*?[\\/]Temp)[\\/].+/u, "$1/…").replace(/^(.*?node_modules\/(?:@[^/]+\/)?[^/]+)\/.+/u, "$1/…");
}

function effectsOf(effects: Effect[]): Effect[] {
	const by = new Map<string, Effect>();

	for (const effect of effects) {
		const each = {
			...effect,
			"resource": placed(effect.resource)
		};
		const key = [
			each.capability,
			each.resource,
			each.how,
			each.package,
			each.decided
		].join("\0");

		by.set(key, {
			...each,
			"calls": each.calls + (by.get(key)?.calls ?? 0)
		});
	}

	return [
		...by.values()
	];
}

const runtimeRan = (run: RunEnvelope): string => runtimeOf(environmentKey(run.environment));

// The runs to share: the latest of each test, and of each program that isn't one, as a test's standing is its latest
// outcome; and each that alone reached some statement (`alone`, when those ended).
function telling(runs: RunEnvelope[], alone: ReadonlySet<string>): RunEnvelope[] {
	const latest = new Map<string, RunEnvelope>();

	for (const run of runs) {
		for (const id of run.tests === undefined || run.tests.length === 0
			? [run.entry]
			: run.tests.map((test) => test.id)) {
			latest.set(id + "\0" + runtimeRan(run), run);
		}
	}

	const kept = new Set(latest.values());

	return runs.filter((run) => kept.has(run) || alone.has(run.endedAt));
}

function measuredIn(runs: RunEnvelope[], timed: [string, Timed[]][], before: Measured[]): Measured[] {
	const now: Measured[] = [];

	for (const [program, all] of Map.groupBy(runs.filter((run) => run.stopped !== true), (run) => run.entry)) {
		const its = all.slice(-MOST_READINGS);
		const tests = Map.groupBy(its.flatMap((run) => run.tests ?? []).filter((test) => test.outcome === "pass" && test.ms !== undefined), (test) => test.id);

		now.push({
			"program": program,
			"runs": its.length,
			"clean": its.filter((run) => run.exit === 0).length,
			...statisticsOf(its.map((run) => Date.parse(run.endedAt) - Date.parse(run.startedAt)))
		});

		for (const [test, passes] of tests) {
			now.push({
				"program": program,
				"test": test,
				"runs": passes.length,
				...statisticsOf(passes.map((pass) => pass.ms))
			});
		}
	}

	for (const [program, functions] of timed) {
		for (const each of functions) {
			now.push({
				"program": program,
				"file": each.file,
				"function": each.function,
				"runs": each.readings.length,
				...statisticsOf(each.readings)
			});
		}
	}

	// (a profile samples, so a function most runs didn't see has no median to share)
	const measured = new Map(before.map((each) => [
		measuredKey(each),
		each
	]));

	for (const each of now.filter((one) => one.runs >= FEWEST_READINGS && one.median > 0)) {
		measured.set(measuredKey(each), heldOr(measured.get(measuredKey(each)), each));
	}

	return [
		...measured.values()
	];
}

// Which of a file's spans its code has now; undefined where that can't be told, or its code hasn't changed.
export type Present = (file: string) => Promise<ReadonlySet<string> | undefined>;

// What's written reads back as what was meant, or it isn't written.
function checkReadsBack(files: Map<string, Keyed>, texts: Record<string, string>) {
	const read = parseShared(Object.values(texts));

	for (const [file, known] of files) {
		const back = keyed(read.files[file] ?? []);

		if (back.size !== known.size || [...known].some(([key, each]) => (back.get(key) as ReachedLine | undefined)?.by?.join() !== (each as ReachedLine).by?.join())) {
			throw new Error(`What's shared of ${file}'s evidence wouldn't read back as it is.`);
		}
	}
}

// What's gone from the code goes from this machine's evidence too, or the next reduction would share it again.
async function forget(root: string, user: string, spansIn: Map<string, ReadonlySet<string> | undefined>) {
	const evidence = path.join(root, LOCAL_DIR, "evidence", user);

	for (const environment of namesIn(evidence, true)) {
		for (const [file, there] of spansIn) {
			const kept = path.join(evidence, environment, file + ".jsonl");

			if (there !== undefined && fs.existsSync(kept)) {
				const lines = jsonLines(readText(kept)).filter((line) => there.has(line["span"] as string));

				if (lines.length === 0) {
					await fs.rm(kept);
				} else {
					await write(kept, lines.map((line) => JSON.stringify(line) + "\n").join(""));
				}
			}
		}
	}
}

// What's gone from the code: a file (none of its spans are there), a statement, and a test whose file is gone.
function dropGone(files: Map<string, Keyed>, spansIn: Map<string, ReadonlySet<string> | undefined>, standing: ReadonlySet<string>) {
	for (const [file, known] of files) {
		for (const [key, each] of known) {
			const by = each.kind === "reached"
				? each.by?.filter((test) => standing.has(test))
				: undefined;

			if (spansIn.get(file)?.has(each.span) === false || by?.length === 0) {
				known.delete(key);
			} else if (by !== undefined) {
				known.set(key, { ...each, "by": by } as StableObservation);
			}
		}

		if (known.size === 0) {
			files.delete(file);
		}
	}
}

// What a commit shares of `user`'s runs, made from this machine's own (.silo/local/) and what's shared already: coverage
// whole, with each list of tests once; the runs that add something; and each measurement as statistics. What's kept of a
// file that's gone goes, as does what's kept of code gone from one (`present`).
export async function reduce(root: string, user: string, present: Present = async () => Promise.resolve(undefined), parent: Logger = log): Promise<{ "files": number; "runs": number; "of": number }> {
	using span = parent.span("util.silo.reduce.reduce", { "user": user });

	const at = (file: string): string => path.join(root, ...file.split("/"));
	const held = (file: string): boolean => fs.existsSync(at(file));
	const local = loadLocal(root).filter((each) => each.user === user);
	const shared = new Map(loadShared(root).filter((each) => each.user === user).map((each) => [each.runtime, each]));
	const paths = siloPaths(root);

	const mine = (await keptRuns(paths, user, UNSHARED)).filter((run) => run.local !== true);
	const runs = [
		...new Map([
			...parseRuns(readText(at(runsPath(user)))),
			...mine
		].map((run) => [run.id, run])).values()
	].toSorted((one, other) => one.endedAt.localeCompare(other.endedAt));
	const times = at(localTimesDir(user));
	const alone = new Set<string>();
	const spansIn = new Map<string, ReadonlySet<string> | undefined>();
	let wrote = 0;

	for (const runtime of sorted([
		...local.map((each) => runtimeOf(each.environment)),
		...shared.keys(),
		...namesIn(times, true).map(runtimeOf),
		...runs.map(runtimeRan)
	])) {
		const before = shared.get(runtime) ?? parseShared([]);
		const sources = local.filter((each) => runtimeOf(each.environment) === runtime).map((each) => ({
			"latest": each.reachers.map((reacher) => reacher.at).toSorted().at(-1) ?? "",
			"reachers": each.reachers,
			"files": Object.entries(each.files).map(([file, observations]): [string, StableObservation[]] => [
				file,
				stableOf(observations)
			])
		})).toSorted((one, other) => other.latest.localeCompare(one.latest));
		const { reachers, files } = folded([
			...sources,
			{
				"reachers": before.reachers,
				"files": Object.entries(before.files)
			}
		].map((source) => ({
			"reachers": new Map(source.reachers.map((reacher) => [reacher.key, reacher])),
			"files": new Map(source.files.map(([file, observations]) => [
				file,
				keyed(observations)
			]))
		})));

		for (const file of files.keys()) {
			if (!spansIn.has(file)) {
				spansIn.set(file, held(file)
					? await present(file)
					: new Set());
			}
		}

		const standing = new Set([
			...reachers.values()
		].filter((reacher) => held(reacher.file)).map((reacher) => reacher.key));

		dropGone(files, spansIn, standing);

		for (const only of [
			...files.values()
		].flatMap((known) => [
			...known.values()
		]).filter((each) => each.kind === "reached" && each.by?.length === 1)) {
			alone.add(reachers.get((only as ReachedLine).by[0]).at);
		}

		const timed = namesIn(times, true).filter((environment) => runtimeOf(environment) === runtime).flatMap((environment) => linesUnder(path.join(times, environment)).map((program): [string, Timed[]] => [
			program,
			parseTimed(readText(path.join(times, environment, program + ".jsonl")))
		]));
		const measured = measuredIn(runs.filter((run) => runtimeRan(run) === runtime), timed, before.measured).filter((each) => each.file === undefined || (held(each.file) && held(each.program)));
		const texts = sharedTexts(reachers, files, measured, before);
		const folder = at(sharedEvidenceDir(user, runtime));

		checkReadsBack(files, texts);

		for (const name of namesIn(folder, false).filter((each) => texts[each] === undefined)) {
			await fs.rm(path.join(folder, name));
		}

		for (const [name, text] of Object.entries(texts)) {
			await write(path.join(folder, name), text);
			wrote += 1;
		}
	}

	await forget(root, user, spansIn);

	const kept = telling(runs, alone).map((run) => (run.effects === undefined
		? run
		: {
				...run,
				"effects": effectsOf(run.effects)
			}));

	if (kept.length > 0) {
		await write(at(runsPath(user)), storedRuns(kept));
	}

	const newest = new Set([
		...Map.groupBy(mine, (run) => run.entry + "\0" + runtimeRan(run)).values()
	].flatMap((its) => its.slice(-MOST_READINGS)).map((run) => run.id));
	const older = new Set(mine.map((run) => run.id).filter((id) => !newest.has(id)));

	// (one kept since the runs were read is newer than any that goes)
	await packRuns(paths, user, (run) => !older.has(run.id));

	span.end({ "files": wrote, "runs": kept.length, "of": runs.length });

	return { "files": wrote, "runs": kept.length, "of": runs.length };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { evidenceText, foldReached, foldValues, reachedBy, reachersText, reachKey } = await import("./evidence.js");
	const { keepRun, nodeEnvironment } = await import("./runs.js");

	const root = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-reduce-"));
	const CHROME = "default.preview.chromium-159.windows";
	const SHARED = ".silo/evidence/ada/default.preview.chromium.windows";
	const put = async (file: string, text: string) => write(path.join(root, file), text);
	const read = (file: string) => readText(path.join(root, file));

	// What tests reached of files, as the editor keeps it on the machine: each statement's tests, and who they are.
	async function reach(environment: string, at: string, files: Record<string, Record<string, string[]>>) {
		const names = sorted(Object.values(files).flatMap((spans) => Object.values(spans).flat()));

		await put(localReachersPathFor("ada", environment), reachersText(names.map((name) => ({
			"key": reachKey("src/tabs.test.ts", name),
			"file": "src/tabs.test.ts",
			"name": name,
			"at": at,
			"files": Object.keys(files).filter((file) => Object.values(files[file]).flat().includes(name))
		}))));

		for (const [file, spans] of Object.entries(files)) {
			const run = { "id": "r", "at": at };
			// (each where it was in the version the run counted: its line, by its order)
			const counted = foldReached([], Object.keys(spans).map((span, index) => ({
				"span": span,
				"count": 1,
				"version": "blob of " + file,
				"at": `${String(index + 1)}:1-${String(index + 1)}:9`
			})), run);
			const seen = foldValues(counted, [
				{
					"span": "value of " + file,
					"seen": 2,
					"nullish": 1,
					"tags": { "string": 2 }
				}
			], run);

			await put(`.silo/local/evidence/ada/${environment}/${file}.jsonl`, evidenceText(reachedBy(seen, new Set(), Object.fromEntries(Object.entries(spans).map(([span, by]) => [
				span,
				by.map((name) => reachKey("src/tabs.test.ts", name))
			])))));
		}
	}

	// Which tests reached each statement, as whoever has only what's shared reads it.
	function reached() {
		const [{ reachers, files }] = loadShared(root);
		const names = new Map(reachers.map((reacher) => [reacher.key, reacher.name]));

		return Object.fromEntries(Object.entries(files).map(([file, observations]) => [
			file,
			Object.fromEntries(observations.filter((each) => each.kind === "reached").map((each) => [
				each.span,
				(each.by ?? []).map((key) => names.get(key)).toSorted()
			]))
		]));
	}

	const run = (id: string, day: number, ms: number, more: Partial<RunEnvelope> = {}): RunEnvelope => ({
		"type": "run",
		"id": id,
		"title": "node src/tabs.test.ts",
		"entry": "src/tabs.test.ts",
		"cwd": "",
		"startedAt": new Date(Date.UTC(2026, 11, day)).toISOString(),
		"endedAt": new Date(Date.UTC(2026, 11, day) + ms).toISOString(),
		"exit": 0,
		"user": "ada",
		"environment": nodeEnvironment(),
		"files": { "src/tabs.ts": "oid" + String(day) },
		...more
	});

	try {
		for (const file of ["src/tabs.ts", "src/tabs.test.ts", "src/find.ts"]) {
			await put(file, "export {};\n");
		}

		// Coverage is shared whole: each statement with every test that reached it, and what else was seen there.
		const all = {
			"src/tabs.ts": {
				"one": ["opens", "closes"],
				"two": ["opens", "closes"],
				"three": ["opens"]
			},
			"src/find.ts": {
				"four": ["closes"]
			}
		};
		const sortedBy = (files: typeof all) => Object.fromEntries(Object.entries(files).map(([file, spans]) => [
			file,
			Object.fromEntries(Object.entries(spans).map(([span, by]) => [
				span,
				by.toSorted()
			]))
		]));

		await reach(CHROME, "2026-12-01T00:00:00.000Z", all);
		await reduce(root, "ada");
		assert.deepEqual(reached(), sortedBy(all));
		assert.deepEqual(loadShared(root)[0].files["src/find.ts"].filter((each) => each.kind === "value"), [
			{
				"key": "bablr1",
				"kind": "value",
				"span": "value of src/find.ts",
				"runs": 1,
				"tags": ["string"],
				"nullish": true
			}
		]);

		// Each statement keeps where it was in the version its run counted, as whoever has only what's shared reads it.
		assert.deepEqual(loadShared(root)[0].files["src/tabs.ts"].filter((each) => each.kind === "reached").map((each) => [each.span, each.version, each.at]).toSorted(([one], [other]) => one.localeCompare(other)), [
			["one", "blob of src/tabs.ts", "1:1-1:9"],
			["three", "blob of src/tabs.ts", "3:1-3:9"],
			["two", "blob of src/tabs.ts", "2:1-2:9"]
		]);

		// Reduced again, nothing changes; and a machine with only what's shared reduces it to the same.
		const before = read(SHARED + "/src.jsonl");
		const local = path.join(root, ".silo", "local");

		await reduce(root, "ada");
		assert.equal(read(SHARED + "/src.jsonl"), before);
		await fs.rename(local, local + "-away");
		await reduce(root, "ada");
		assert.equal(read(SHARED + "/src.jsonl"), before);
		await fs.rename(local + "-away", local);

		// A new test that reaches what others did changes the lists, and not a line of the files it reached.
		const more = {
			"src/tabs.ts": {
				"one": ["opens", "closes", "moves"],
				"two": ["opens", "closes", "moves"],
				"three": ["opens", "moves"]
			},
			"src/find.ts": all["src/find.ts"]
		};

		await reach(CHROME, "2026-12-02T00:00:00.000Z", more);
		await reduce(root, "ada");
		assert.equal(read(SHARED + "/src.jsonl"), before);
		assert.deepEqual(reached(), sortedBy(more));

		// A newer browser isn't a new tree: a test counts as its latest run, in whichever, had it, and those it hasn't run
		// yet stay.
		await reach("default.preview.chromium-160.windows", "2026-12-03T00:00:00.000Z", {
			"src/tabs.ts": {
				"three": ["closes"]
			}
		});
		await reduce(root, "ada");
		assert.deepEqual(fs.readdirSync(path.join(root, ".silo", "evidence", "ada")), ["default.preview.chromium.windows"]);
		assert.deepEqual(reached()["src/tabs.ts"], {
			"one": ["moves", "opens"],
			"two": ["moves", "opens"],
			"three": ["closes", "moves", "opens"]
		});

		// Code that's gone takes what's kept of it, for good: a statement edited away, and a file.
		await reduce(root, "ada", async (file) => Promise.resolve(file === "src/tabs.ts"
			? new Set(["one", "three"])
			: undefined));
		await reduce(root, "ada");
		assert.deepEqual(Object.keys(reached()["src/tabs.ts"]), ["one", "three"]);
		await fs.rm(path.join(root, "src", "find.ts"));
		await reduce(root, "ada");
		assert.deepEqual(Object.keys(reached()), ["src/tabs.ts"]);

		// Of the runs: each test's latest, with the files it ran, and a program's times as statistics.
		const paths = siloPaths(root);
		const keepAll = async (runs: RunEnvelope[]) => Promise.all(runs.map(async (each) => keepRun(paths, each)));
		const shared = () => parseRuns(read(runsPath("ada")));
		const program = () => loadShared(root).flatMap((each) => each.measured).find((each) => each.program === "src/tabs.test.ts" && each.test === undefined && each.function === undefined);
		const opens = (outcome: "pass" | "fail") => ({
			"tests": [
				{ "id": "src/tabs.test.ts#opens", "outcome": outcome }
			]
		});

		await keepAll([100, 110, 90, 105].map((ms, index) => run("a" + String(index), index + 1, ms, opens("pass"))));
		await reduce(root, "ada");
		assert.deepEqual(shared().map((each) => [each.id, each.files, each.tests]), [
			[
				"a3",
				{ "src/tabs.ts": "oid4" },
				opens("pass").tests
			]
		]);

		const first = program();

		assert.deepEqual([first.runs, first.clean, first.median], [4, 4, 105]);

		// One more run much like them changes no measurement; a few twice as slow do.
		await keepRun(paths, run("b", 5, 102, opens("pass")));
		await reduce(root, "ada");
		assert.deepEqual(program(), first);
		await keepAll([200, 210, 205, 202].map((ms, index) => run("c" + String(index), index + 6, ms, opens("fail"))));
		await reduce(root, "ada");
		assert.ok(program().median >= 200);

		// A run that alone reached some statement stays, however old: here, the one whose test alone drags a tab.
		const alone = run("alone", 1, 100, { "endedAt": "2026-12-02T00:00:00.000Z" });

		await keepAll([
			alone,
			{ ...alone, "id": "later", "endedAt": "2026-12-12T00:00:00.000Z" }
		]);
		await reach(CHROME, alone.endedAt, {
			"src/tabs.ts": {
				"three": ["opens", "drags"],
				"five": ["drags"]
			}
		});
		await reduce(root, "ada");
		assert.ok(shared().some((each) => each.id === "alone"));

		// The machine keeps each program's newest readings, not every one, and shares none that says it's local, nor what a run
		// saw.
		await keepAll(Array.from({ "length": 30 }, (_, index) => ({
			...run("d" + String(index), index + 1, 100, { "entry": "src/newer.ts" }),
			"saw": {}
		})));
		await keepRun(paths, {
			...run("used", 40, 100, { "entry": "src/used.ts" }),
			"local": true
		});
		await reduce(root, "ada");
		assert.deepEqual((await keptRuns(paths, "ada")).map((each) => each.id).filter((id) => id.startsWith("d") || id === "used"), [
			...Array.from({ "length": MOST_READINGS }, (_, index) => "d" + String(index + 10)),
			"used"
		]);
		assert.equal(shared().some((each) => each.id === "used" || "saw" in each), false);
		assert.ok(shared().some((each) => each.id === "d29"));

		// A function's own time, over a program's profiles: one a profile didn't sample took none that run, and one most
		// didn't sample isn't shared.
		let timed: Timed[] = [];

		for (const ms of [10, 12, 11, 10]) {
			timed = foldTimed(timed, [
				{ "file": "src/tabs.ts", "function": "open", "ms": ms },
				...ms === 12
					? [
							{ "file": "src/tabs.ts", "function": "rare", "ms": 1 }
						]
					: []
			]);
		}

		assert.deepEqual(timed.map((each) => each.readings), [
			[10, 12, 11, 10],
			[0, 1, 0, 0]
		]);
		await put(localTimesDir("ada") + "/default.node.node-24.windows/src/tabs.test.ts.jsonl", timedText(timed));
		await reduce(root, "ada");
		assert.deepEqual(loadShared(root).flatMap((each) => each.measured).filter((each) => each.function !== undefined).map((each) => [each.function, each.median]), [
			["open", 10]
		]);
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
