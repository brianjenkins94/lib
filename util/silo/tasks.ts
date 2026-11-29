/**
 * silo — tasks (pure, zero-dep): work to do, kept as decisions about it and held to the code, as the ledger keeps
 * features (the user, 2026-11-29: "silo is going to need to become something of a project management tool as well";
 * "let's do it"). A task is a file of its own, `.silo/tasks/<id>.json` (./layout `tasksDir`), JSON with its prose in
 * strings: what it's for (`title`, `why`), the feature it serves (a ledger entry's name), the tasks it waits on
 * (`blockedBy`) or came out of (`discoveredFrom`), and what done means, as `criteria`, each saying it in words and naming
 * the tests that show it (./evidence `testId`: `<file>#<titles>`).
 *
 * Done isn't stored: a task is done when it has criteria, each names tests, and each test's latest run passed (./outcomes
 * `runStandings`, from `.silo/runs/`). What's stored is what a person decides about it, `claim`: doing, held or dropped.
 * So its state is, in order: dropped or held, as claimed; done, as its tests show; blocked, while a task it waits on
 * isn't done; doing, as claimed; else ready.
 *
 * Drift (`taskDrift`), each an error with both ways out, as the ledger's:
 *   unreadable task      a file under the tasks folder that isn't one (not JSON, no title, an unknown claim, an id
 *                        that isn't a slug)
 *   unknown feature      it serves a feature the ledger doesn't have
 *   unknown task         it waits on, or came out of, a task that isn't there
 *   foreign test         a criterion's test isn't one its feature names (its file in none of the feature's `tests`)
 *   missing test         a criterion's test's file isn't there
 *   test misses feature  the last run's reach has the test, and it ran none of its feature's code
 */

import type { Drift, Ledger } from "./ledger";
import type { TestStanding } from "./outcomes";
import { isEntry } from "@brianjenkins94/util/env";

export type Claim = "doing" | "held" | "dropped";

export const CLAIMS: Claim[] = ["doing", "held", "dropped"];

export interface Criterion { "says": string; "tests"?: string[] }

export interface Task {
	"title": string;
	"why"?: string;
	"feature"?: string;
	"criteria"?: Criterion[];
	"blockedBy"?: string[];
	"discoveredFrom"?: string;
	"claim"?: Claim;
	"since"?: string;
}

export type TaskState = "dropped" | "held" | "done" | "blocked" | "doing" | "ready";

export interface TaskStatus {
	"state": TaskState;
	/** Each criterion, with each test's latest verdict (`not run`: no run has it), and whether it's met. */
	"criteria": { "says": string; "tests": { "id": string; "verdict": TestStanding["last"]["verdict"] | "not run" }[]; "met": boolean }[];
	/** The tasks it waits on that aren't done. */
	"waitingOn": string[];
}

/** The JSON Schema of a task file, for an editor to complete and check it as it's typed. */
export const TASK_SCHEMA = {
	"$schema": "https://json-schema.org/draft/2020-12/schema",
	"title": "A silo task",
	"type": "object",
	"required": ["title"],
	"additionalProperties": false,
	"properties": {
		"$schema": { "type": "string" },
		"title": { "type": "string", "minLength": 1, "description": "What the work is." },
		"why": { "type": "string", "description": "Why it's wanted, and who said so." },
		"feature": { "type": "string", "description": "The feature it serves: an entry's name in .silo/features.json." },
		"criteria": { "type": "array", "description": "What done means: each in words, with the tests that show it. Done when every test named passes.", "items": { "type": "object", "required": ["says"], "additionalProperties": false, "properties": { "says": { "type": "string", "minLength": 1 }, "tests": { "type": "array", "items": { "type": "string", "pattern": "^[^#]+#.+$", "description": "<file>#<title> › <title>" } } } } },
		"blockedBy": { "type": "array", "items": { "type": "string" }, "description": "Tasks it waits on, by id (their file's name)." },
		"discoveredFrom": { "type": "string", "description": "The task it came out of." },
		"claim": { "enum": CLAIMS, "description": "What a person decided: doing, held or dropped. Done isn't claimed: its tests show it." },
		"since": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" }
	}
} as const;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** A task file's `text` read, or why it isn't one. */
export function parseTask(id: string, text: string): Task | string {
	let parsed: unknown;

	if (!ID.test(id)) {
		return `${id} isn't a task's id: lowercase words and digits joined by -`;
	}

	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return `it isn't JSON (${error instanceof Error ? error.message : String(error)})`;
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return "it isn't an object";
	}

	const task = parsed as Record<string, unknown>;
	const strings = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((each) => typeof each === "string"));

	if (typeof task["title"] !== "string" || task["title"] === "") {
		return "it has no title";
	}

	if (task["claim"] !== undefined && !CLAIMS.includes(task["claim"] as Claim)) {
		return `its claim is ${JSON.stringify(task["claim"])}: one of ${CLAIMS.join(", ")} (done isn't claimed: its tests show it)`;
	}

	if (!strings(task["blockedBy"]) || (task["criteria"] !== undefined && (!Array.isArray(task["criteria"]) || !task["criteria"].every((each: unknown) => typeof each === "object" && each !== null && typeof (each as Criterion).says === "string" && strings((each as Criterion).tests))))) {
		return "its blockedBy or criteria aren't as the schema has them";
	}

	const known = new Set(Object.keys(TASK_SCHEMA.properties));
	const unknown = Object.keys(task).filter((key) => !known.has(key));

	return unknown.length > 0 ? `it has ${unknown.map((key) => `\`${key}\``).join(", ")}, which a task doesn't` : task as unknown as Task;
}

/** The file a test's id names. */
const fileOf = (test: string): string => test.slice(0, test.indexOf("#"));

/** Whether `file` is `path` or under it. */
const holds = (path: string, file: string): boolean => file === path.replace(/\/+$/u, "") || file.startsWith(path.replace(/\/+$/u, "") + "/");

/** Each task's state, from its claim, its criteria's tests' latest runs, and the tasks it waits on. */
export function taskStates(tasks: ReadonlyMap<string, Task>, standings: ReadonlyMap<string, TestStanding>): Map<string, TaskStatus> {
	const met = new Map<string, TaskStatus["criteria"]>();
	const done = (id: string): boolean => {
		const criteria = met.get(id);

		return criteria !== undefined && criteria.length > 0 && criteria.every((criterion) => criterion.met);
	};

	for (const [id, task] of tasks) {
		met.set(id, (task.criteria ?? []).map((criterion) => {
			const tests = (criterion.tests ?? []).map((test) => ({ "id": test, "verdict": standings.get(test)?.last.verdict ?? "not run" as const }));

			return { "says": criterion.says, "tests": tests, "met": tests.length > 0 && tests.every((test) => test.verdict === "pass") };
		}));
	}

	return new Map([...tasks].map(([id, task]) => {
		const waitingOn = (task.blockedBy ?? []).filter((other) => !done(other));
		const state: TaskState = task.claim === "dropped" || task.claim === "held" ? task.claim : done(id) ? "done" : waitingOn.length > 0 ? "blocked" : task.claim === "doing" ? "doing" : "ready";

		return [id, { "state": state, "criteria": met.get(id)!, "waitingOn": waitingOn }];
	}));
}

/** How many tasks are in each state, said in a line. */
export function taskSummary(states: ReadonlyMap<string, TaskStatus>): string {
	const counts = Map.groupBy([...states.values()], (status) => status.state);
	const order: TaskState[] = ["ready", "doing", "blocked", "done", "held", "dropped"];

	return `Tasks: ${order.filter((state) => counts.has(state)).map((state) => `${String(counts.get(state)!.length)} ${state}`).join(", ") || "none"}.`;
}

/** The tasks' drift from the ledger, the repository and the last run's reach (`ran`: the files each test ran, by its id;
 *  ./observed `filesRanByTest`). `read`: each task by id, or why it isn't one. */
export function taskDrift(read: ReadonlyMap<string, Task | string>, facts: { "ledger": Ledger; "exists": (path: string) => boolean; "ran"?: ReadonlyMap<string, ReadonlySet<string>>; "folder": string }): Drift[] {
	const found: Drift[] = [];
	const live = (name: string): boolean => facts.ledger[name] !== undefined && facts.ledger[name].status !== "removed" && facts.ledger[name].status !== "stopped";

	for (const [id, task] of [...read].sort(([one], [other]) => one.localeCompare(other))) {
		const where = `${facts.folder}/${id}.json`;

		if (typeof task === "string") {
			found.push({ "check": "unreadable task", "message": `${where} isn't a task: ${task}`, "code": "nothing", "decision": "write it as the schema has a task (silo tasks.ts TASK_SCHEMA), or move it out of the tasks folder" });
			continue;
		}

		if (task.feature !== undefined && !live(task.feature)) {
			found.push({ "check": "unknown feature", "message": `${where} serves "${task.feature}", which the ledger has no live entry for`, "code": "nothing", "decision": "name the feature it serves as the ledger has it, or declare that feature first" });
		}

		for (const other of [...task.blockedBy ?? [], ...task.discoveredFrom === undefined ? [] : [task.discoveredFrom]]) {
			if (!read.has(other)) {
				found.push({ "check": "unknown task", "message": `${where} names ${other}, and there's no ${facts.folder}/${other}.json`, "code": "nothing", "decision": "name a task that's there, or take it out" });
			}
		}

		const feature = task.feature === undefined || !live(task.feature) ? undefined : facts.ledger[task.feature]!;

		for (const test of (task.criteria ?? []).flatMap((criterion) => criterion.tests ?? [])) {
			const file = fileOf(test);

			if (!facts.exists(file)) {
				found.push({ "check": "missing test", "message": `${where} names ${test}, and ${file} isn't there`, "code": "write the test", "decision": "name the test as it is now, or take it out of the criterion" });
				continue;
			}

			if (feature !== undefined && !(feature.tests ?? []).some((path) => holds(path, file))) {
				found.push({ "check": "foreign test", "message": `${where} names ${test}, and "${task.feature}" doesn't name ${file} among its tests`, "code": "test it with one of the feature's tests", "decision": `add ${file} to "${task.feature}"'s tests, or name the feature it does test` });
			}

			const ran = facts.ran?.get(test);

			if (feature !== undefined && ran !== undefined && ![...ran].some((each) => (feature.paths ?? []).some((path) => holds(path, each)))) {
				found.push({ "check": "test misses feature", "message": `${where} names ${test}, and the last run's reach has it running none of "${task.feature}"'s code`, "code": "make the test run what it says it shows", "decision": "name a test that runs the feature, or the feature it does run" });
			}
		}
	}

	return found;
}

if (isEntry(import.meta)) {
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const standing = (verdict: TestStanding["last"]["verdict"]): TestStanding => ({ "id": "", "runs": 1, "last": { "verdict": verdict, "run": "r", "commit": "c", "at": "2026-11-29T00:00:00Z" } } as TestStanding);
		const standings = new Map([["test/a.test.mjs#saves", standing("pass")], ["test/a.test.mjs#loads", standing("fail")]]);
		const task = (more: Partial<Task> = {}): Task => ({ "title": "t", ...more });

		// Parsing: a task, or why it isn't one.
		assert.deepEqual(parseTask("save-it", JSON.stringify({ "title": "Save it", "claim": "doing" })), { "title": "Save it", "claim": "doing" });
		assert.match(parseTask("Save It", "{}") as string, /isn't a task's id/u);
		assert.match(parseTask("a", "{") as string, /isn't JSON/u);
		assert.equal(parseTask("a", "{}"), "it has no title");
		assert.match(parseTask("a", JSON.stringify({ "title": "t", "claim": "done" })) as string, /done isn't claimed/u);
		assert.equal(parseTask("a", JSON.stringify({ "title": "t", "status": "open" })), "it has `status`, which a task doesn't");
		assert.match(parseTask("a", JSON.stringify({ "title": "t", "criteria": [{ "tests": ["x"] }] })) as string, /criteria/u);

		// States: done from passing tests, not a claim; blocked until what it waits on is done; held and dropped as claimed.
		const states = taskStates(new Map([
			["saves", task({ "criteria": [{ "says": "it saves", "tests": ["test/a.test.mjs#saves"] }], "claim": "doing" })],
			["loads", task({ "criteria": [{ "says": "it loads", "tests": ["test/a.test.mjs#loads"] }] })],
			["after-saves", task({ "blockedBy": ["saves"] })],
			["after-loads", task({ "blockedBy": ["loads"], "claim": "doing" })],
			["untested", task({ "criteria": [{ "says": "something", "tests": [] }] })],
			["unrun", task({ "criteria": [{ "says": "new", "tests": ["test/a.test.mjs#new"] }] })],
			["parked", task({ "claim": "held", "blockedBy": ["loads"] })]
		]), standings);

		assert.deepEqual(Object.fromEntries([...states].map(([id, status]) => [id, status.state])), { "saves": "done", "loads": "ready", "after-saves": "ready", "after-loads": "blocked", "untested": "ready", "unrun": "ready", "parked": "held" });
		assert.deepEqual(states.get("unrun")!.criteria[0]!.tests, [{ "id": "test/a.test.mjs#new", "verdict": "not run" }]);
		assert.deepEqual(states.get("after-loads")!.waitingOn, ["loads"]);
		assert.equal(taskSummary(states), "Tasks: 4 ready, 1 blocked, 1 done, 1 held.");
		assert.equal(taskSummary(new Map()), "Tasks: none.");

		// Drift: what a task names that isn't so.
		const ledger: Ledger = { "Saving": { "status": "active", "why": "w", "since": "2026-11-29", "what": "Saves.", "paths": ["src/save.ts"], "tests": ["test/a.test.mjs"] }, "Gone": { "status": "removed", "why": "w", "since": "2026-11-29" } };
		const drifted = (read: Map<string, Task | string>, ran?: Map<string, Set<string>>): string[][] => taskDrift(read, { "ledger": ledger, "exists": (path) => path === "test/a.test.mjs" || path === "test/b.test.mjs", "folder": ".silo/tasks", ...ran === undefined ? {} : { "ran": ran } }).map((each) => [each.check, each.message]);

		assert.deepEqual(drifted(new Map<string, Task | string>([
			["ok", task({ "feature": "Saving", "criteria": [{ "says": "it saves", "tests": ["test/a.test.mjs#saves"] }] })],
			["broken", "it has no title"],
			["stale", task({ "feature": "Gone", "blockedBy": ["nowhere"], "criteria": [{ "says": "x", "tests": ["test/gone.test.mjs#x"] }] })],
			["elsewhere", task({ "feature": "Saving", "criteria": [{ "says": "x", "tests": ["test/b.test.mjs#x"] }] })]
		])), [
			["unreadable task", ".silo/tasks/broken.json isn't a task: it has no title"],
			["foreign test", ".silo/tasks/elsewhere.json names test/b.test.mjs#x, and \"Saving\" doesn't name test/b.test.mjs among its tests"],
			["unknown feature", ".silo/tasks/stale.json serves \"Gone\", which the ledger has no live entry for"],
			["unknown task", ".silo/tasks/stale.json names nowhere, and there's no .silo/tasks/nowhere.json"],
			["missing test", ".silo/tasks/stale.json names test/gone.test.mjs#x, and test/gone.test.mjs isn't there"]
		]);
		assert.deepEqual(drifted(new Map([["ok", task({ "feature": "Saving", "criteria": [{ "says": "it saves", "tests": ["test/a.test.mjs#saves"] }] })]]), new Map([["test/a.test.mjs#saves", new Set(["src/other.ts"])]])), [["test misses feature", ".silo/tasks/ok.json names test/a.test.mjs#saves, and the last run's reach has it running none of \"Saving\"'s code"]]);
		assert.deepEqual(drifted(new Map([["ok", task({ "feature": "Saving", "criteria": [{ "says": "it saves", "tests": ["test/a.test.mjs#saves"] }] })]]), new Map([["test/a.test.mjs#saves", new Set(["src/save.ts"])]])), [], "its reach runs the feature's code");
	})();
}
