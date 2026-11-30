/**
 * silo — the work (pure, zero-dep): what's to do, derived rather than written down beside the code (the user, 2026-11-29:
 * "features are the unit, derive the rest"). The unit is a feature, an entry in the ledger (./ledger); what's to do about
 * each is what the ledger, its tests' latest runs (./outcomes `runStandings`) and the checks say of it now:
 *
 *   planned    a planned feature, decided and not built: not started (nothing it names is there), under way (some of
 *              it is), or built (each test it names is there and every test in them passed in its latest run: the
 *              ledger is behind, `planned but built`). One that names no tests can't be told built: what done means is
 *              its tests.
 *   failing    a live feature's test whose latest run failed
 *   untested   an active feature that names no tests and doesn't say why (`no tests: …` in its why)
 *   decision   a question still to decide about it (its `open`): a person's to answer
 *   finding    a check's finding (./ledger's drift, `silo check`'s), on the feature it's about; one about none is the
 *              repository's (a way in or a file no feature owns)
 *
 * Parked features aren't work now: they're listed with why. Stopped and removed ones aren't listed: what's left of them is
 * findings. Whose a test is, is the ledger's: the features whose `tests` hold its file.
 */

import type { Drift, Ledger, LedgerStatus } from "./ledger";
import type { TestStanding } from "./outcomes";
import { isEntry } from "@brianjenkins94/util/env";

export type PlannedState = "not started" | "under way" | "built";

export type WorkKind = "planned" | "failing" | "decision" | "untested" | "finding";

export interface WorkItem {
	"kind": WorkKind;
	"says": string;
	/** A finding's check. */
	"check"?: string;
	/** A finding's two ways out. */
	"code"?: string;
	"decision"?: string;
	/** The tests it's about, by id (`<file>#<titles>`). */
	"tests"?: string[];
}

export interface FeatureWork {
	"name": string;
	"status": LedgerStatus;
	"why": string;
	"what"?: string;
	"area"?: string;
	/** A planned feature's progress. */
	"planned"?: PlannedState;
	/** The tests it names (files or folders): what runs it. */
	"tests": string[];
	"items": WorkItem[];
}

export interface Work {
	/** The features with something to do, and every planned one: failing first, then what's built and not said so, then
	 *  by how much there is, planned ones under way before those not started. */
	"features": FeatureWork[];
	/** Findings about no feature. */
	"repository": WorkItem[];
	"parked": { "name": string; "why": string; "since": string; "open"?: string[] }[];
	"summary": string;
}

/** A finding as `silo check` has one: a drift, or a check of its own. */
export type Finding = Omit<Drift, "check"> & { "check": string };

/** Whether `file` is `path` or under it. */
const holds = (path: string, file: string): boolean => file === path.replace(/\/+$/u, "") || file.startsWith(path.replace(/\/+$/u, "") + "/");

const fileOf = (id: string): string => id.slice(0, id.indexOf("#"));

const LIVE = new Set<LedgerStatus>(["planned", "active", "experiment"]);

/** The active features that name no tests, and whose `why` doesn't say why there are none (`no tests: …`): nothing
 *  notices when one stops working. */
export function untested(ledger: Ledger): Finding[] {
	return Object.entries(ledger).filter(([, entry]) => entry.status === "active" && (entry.what !== undefined || entry.ways !== undefined || entry.tests !== undefined) && (entry.tests ?? []).length === 0 && !/\bno tests: \S/u.test(entry.why)).map(([name]) => ({
		"check": "no tests",
		"entry": name,
		"message": `"${name}" names no tests, so nothing notices when it stops working`,
		"code": "test it, and name the test in its `tests`",
		"decision": "say in its why that it has none, and why (`no tests: …`)"
	}));
}

/** A planned feature's progress: built when each test it names is there and every test in them passed in its latest run;
 *  under way when anything it names is there; else not started. */
export function plannedState(entry: Ledger[string], exists: (path: string) => boolean, standings: readonly TestStanding[]): PlannedState {
	const tests = entry.tests ?? [];
	const ran = (path: string): TestStanding[] => standings.filter((standing) => holds(path, fileOf(standing.id)));

	if (tests.length > 0 && tests.every((path) => exists(path) && ran(path).length > 0 && ran(path).every((standing) => standing.last.verdict === "pass"))) {
		return "built";
	}

	return [
		...entry.paths ?? [],
		...tests
	].some((path) => exists(path))
		? "under way"
		: "not started";
}

/** The planned features their tests show built: the ledger is behind the code. */
export function plannedDrift(ledger: Ledger, exists: (path: string) => boolean, standings: readonly TestStanding[]): Drift[] {
	return Object.entries(ledger).filter(([, entry]) => entry.status === "planned" && plannedState(entry, exists, standings) === "built").map(([name, entry]) => ({
		"check": "planned but built",
		"entry": name,
		"message": `"${name}" is planned, and its tests (${(entry.tests ?? []).join(", ")}) are there and passed in their latest runs`,
		"code": "nothing: it's built",
		"decision": "make it active, with why it stays"
	}));
}

const PLANNED_SAYS: Record<PlannedState, string> = {
	"not started": "planned: nothing it names is there yet",
	"under way": "planned: under way, its tests not all there and passing",
	"built": "planned, and built: its tests are there and pass, so make it active"
};

/** What's to do, by feature (`findings`: `silo check`'s, the ledger's drift among them; untested and planned features
 *  are worked out here, so a finding of those is left out). */
export function workOf(input: { "ledger": Ledger; "exists": (path: string) => boolean; "standings": readonly TestStanding[]; "findings": readonly Finding[] }): Work {
	const { ledger, exists, standings } = input;
	const findings = [
		...input.findings.filter((finding) => finding.check !== "no tests" && finding.check !== "planned but built"),
		...untested(ledger)
	];
	const features: FeatureWork[] = [];

	for (const [name, entry] of Object.entries(ledger)) {
		if (!LIVE.has(entry.status)) {
			continue;
		}

		const tests = entry.tests ?? [];
		const failing = standings.filter((standing) => standing.last.verdict === "fail" && tests.some((path) => holds(path, fileOf(standing.id)))).map((standing) => standing.id);
		const planned = entry.status === "planned"
			? plannedState(entry, exists, standings)
			: undefined;
		const items: WorkItem[] = [
			...failing.length === 0
				? []
				: [
						{ "kind": "failing" as const,"says": `${String(failing.length)} ${failing.length === 1
								? "test"
								: "tests"} failed in ${failing.length === 1
								? "its"
								: "their"} latest run`,"tests": failing }
					],
			...(entry.open ?? []).map((question): WorkItem => ({ "kind": "decision", "says": question })),
			...planned === undefined
				? []
				: [
						{
							"kind": "planned" as const,
							"says": tests.length === 0
								? "planned, with no tests to say what done means: name them in its `tests`"
								: PLANNED_SAYS[planned]
						}
					],
			...findings.filter((finding) => finding.entry === name).map((finding): WorkItem => ({
				"kind": finding.check === "no tests"
					? "untested"
					: "finding",
				"says": finding.message,
				"check": finding.check,
				"code": finding.code,
				"decision": finding.decision
			}))
		];

		if (items.length > 0) {
			features.push({
				"name": name,
				"status": entry.status,
				"why": entry.why,
				...entry.what === undefined
					? {}
					: { "what": entry.what },
				...entry.area === undefined
					? {}
					: { "area": entry.area },
				...planned === undefined
					? {}
					: { "planned": planned },
				"tests": tests,
				"items": items
			});
		}
	}

	const rank = (feature: FeatureWork): number[] => [
		feature.items.some((item) => item.kind === "failing")
			? 0
			: 1,
		feature.planned === "built"
			? 0
			: 1,
		-feature.items.filter((item) => item.kind !== "planned").length,
		feature.planned === "under way"
			? 0
			: feature.planned === "not started"
				? 2
				: 1
	];

	features.sort((one, other) => rank(one).reduce((order, value, index) => order || value - rank(other)[index], 0) || one.name.localeCompare(other.name));

	const repository = findings.filter((finding) => finding.entry === undefined || ledger[finding.entry] === undefined || !LIVE.has(ledger[finding.entry].status)).map((finding): WorkItem => ({
		"kind": "finding",
		"says": finding.message,
		"check": finding.check,
		"code": finding.code,
		"decision": finding.decision
	}));
	const parked = Object.entries(ledger).filter(([, entry]) => entry.status === "parked").map(([name, entry]) => ({ "name": name, "why": entry.why, "since": entry.since, ...entry.open === undefined ? {} : { "open": entry.open } }));

	return {
		"features": features,
		"repository": repository,
		"parked": parked,
		"summary": workSummary(features, repository, parked.length)
	};
}

function workSummary(features: FeatureWork[], repository: WorkItem[], parked: number): string {
	const count = (kind: WorkKind): number => features.filter((feature) => feature.items.some((item) => item.kind === kind)).length;
	const planned = new Map<PlannedState, number>(["under way", "not started", "built"].map((state) => [state as PlannedState, features.filter((feature) => feature.planned === state).length]));
	const plannedSaid = [...planned].filter(([, many]) => many > 0).map(([state, many]) => `${String(many)} ${state}`).join(", ");
	const findings = features.reduce((sum, feature) => sum + feature.items.filter((item) => item.kind === "finding").length, repository.length);
	const decisions = features.reduce((sum, feature) => sum + feature.items.filter((item) => item.kind === "decision").length, 0);
	const parts = [
		count("failing") > 0
			? `${String(count("failing"))} failing`
			: "",
		decisions > 0
			? `${String(decisions)} to decide`
			: "",
		plannedSaid === ""
			? ""
			: `${String(count("planned"))} planned (${plannedSaid})`,
		count("untested") > 0
			? `${String(count("untested"))} untested`
			: "",
		findings > 0
			? `${String(findings)} ${findings === 1
				? "finding"
				: "findings"}`
			: ""
	].filter((part) => part !== "");

	return `Work: ${parts.join(", ") || "nothing to do"}${parked > 0
		? `; ${String(parked)} parked`
		: ""}.`;
}

if (isEntry(import.meta)) {
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const standing = (id: string, verdict: "pass" | "fail"): TestStanding => ({
			"id": id,
			"runs": 1,
			"last": {
				"verdict": verdict,
				"run": "r",
				"commit": "c",
				"at": "2026-11-29"
			},
			"flakes": 0,
			"streak": { "verdict": verdict, "runs": 1 }
		});
		const there = new Set([
			"src/add.ts",
			"test/add.test.mjs",
			"src/subtract.ts",
			"test/divide.test.mjs",
			"test/divide/more.test.mjs"
		]);
		const exists = (path: string): boolean => there.has(path) || [...there].some((file) => file.startsWith(path.replace(/\/+$/u, "") + "/"));
		const ledger: Ledger = {
			"Adding": {
				"status": "active",
				"why": "w",
				"since": "2026-11-01",
				"what": "Adds.",
				"paths": ["src/add.ts"],
				"tests": ["test/add.test.mjs"],
				"area": "Math"
			},
			"Subtracting": {
				"status": "planned",
				"why": "next",
				"since": "2026-11-29",
				"what": "Subtracts.",
				"paths": ["src/subtract.ts"],
				"tests": ["test/subtract.test.mjs"]
			},
			"Multiplying": {
				"status": "planned",
				"why": "later",
				"since": "2026-11-29",
				"what": "Multiplies.",
				"paths": ["src/times.ts"],
				"tests": ["test/times.test.mjs"]
			},
			"Dividing": {
				"status": "planned",
				"why": "now",
				"since": "2026-11-29",
				"what": "Divides.",
				"tests": ["test/divide.test.mjs", "test/divide/"]
			},
			"Rounding": {
				"status": "planned",
				"why": "some day",
				"since": "2026-11-29",
				"what": "Rounds."
			},
			"Logging": {
				"status": "active",
				"why": "w",
				"since": "2026-11-01",
				"what": "Logs.",
				"paths": ["src/log.ts"],
				"open": ["log to a file, or only the console?"]
			},
			"Printing": {
				"status": "active",
				"why": "no tests: it's a console.log",
				"since": "2026-11-01",
				"what": "Prints.",
				"paths": ["src/print.ts"]
			},
			"Graphing": {
				"status": "parked",
				"why": "after the math",
				"since": "2026-11-20",
				"what": "Graphs."
			},
			"Old": { "status": "removed", "why": "gone", "since": "2026-10-01" }
		};
		const standings = [
			standing("test/add.test.mjs#adds", "fail"),
			standing("test/add.test.mjs#adds twice", "pass"),
			standing("test/divide.test.mjs#divides", "pass"),
			standing("test/divide/more.test.mjs#by zero", "pass")
		];
		const findings: Finding[] = [
			{
				"check": "unowned file",
				"message": "src/stray.ts is owned by no feature",
				"code": "c",
				"decision": "d"
			},
			{
				"check": "misplaced",
				"entry": "Adding",
				"message": "\"Adding\" is in Math, and …",
				"code": "c",
				"decision": "d"
			},
			{
				"check": "removed but documented",
				"entry": "Old",
				"message": "\"Old\" was removed, and README.md still names it",
				"code": "c",
				"decision": "d"
			},
			{
				"check": "no tests",
				"entry": "Logging",
				"message": "(silo check's own, worked out here too)",
				"code": "c",
				"decision": "d"
			}
		];
		const work = workOf({
			"ledger": ledger,
			"exists": exists,
			"standings": standings,
			"findings": findings
		});

		// Each feature with what's to do, failing first, then built and not said so; a planned one by how far along it is.
		assert.deepEqual(work.features.map((feature) => [
			feature.name,
			feature.planned ?? feature.status,
			feature.items.map((item) => item.check ?? item.kind)
		]), [
			[
				"Adding",
				"active",
				["failing", "misplaced"]
			],
			[
				"Dividing",
				"built",
				["planned"]
			],
			[
				"Logging",
				"active",
				["decision", "no tests"]
			],
			[
				"Subtracting",
				"under way",
				["planned"]
			],
			[
				"Multiplying",
				"not started",
				["planned"]
			],
			[
				"Rounding",
				"not started",
				["planned"]
			]
		]);
		assert.deepEqual(work.features[0].items[0].tests, ["test/add.test.mjs#adds"]);
		assert.match(work.features.find((feature) => feature.name === "Rounding").items[0].says, /no tests to say what done means/u);
		// What's about no live feature is the repository's; parked ones are listed, not worked.
		assert.deepEqual(work.repository.map((item) => item.check), ["unowned file", "removed but documented"]);
		assert.deepEqual(work.parked, [
			{ "name": "Graphing", "why": "after the math", "since": "2026-11-20" }
		]);
		assert.equal(work.summary, "Work: 1 failing, 1 to decide, 4 planned (1 under way, 2 not started, 1 built), 1 untested, 3 findings; 1 parked.");
		assert.equal(work.features.find((feature) => feature.name === "Logging")!.items[0]!.says, "log to a file, or only the console?");
		// A planned feature its tests show built is the ledger behind the code; a folder of tests counts each file in it.
		assert.deepEqual(plannedDrift(ledger, exists, standings).map((each) => [each.check, each.entry]), [
			["planned but built", "Dividing"]
		]);
		assert.equal(plannedState(ledger["Dividing"], exists, standings.slice(0, 3)), "under way", "a folder none of whose tests ran isn't shown passing");
		assert.deepEqual(untested(ledger).map((each) => each.entry), ["Logging"]);
		assert.equal(workOf({
			"ledger": {},
			"exists": exists,
			"standings": [],
			"findings": []
		}).summary, "Work: nothing to do.");
	})();
}
