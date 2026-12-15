/**
 * silo — the `.silo/` layout (pure, zero-dep): every file silo keeps, where it goes, and whether it's shared. One place
 * for all of it, so every writer (the editor, the command line, an MCP server) agrees.
 *
 *   .silo/
 *     .gitignore                          `!*`, `/local/` — everything goes in git but what stays on this machine
 *     .gitattributes                      `*.jsonl merge=union` — line files merge by keeping both sides
 *     policy.json                         SHARED · the contract: rules people wrote and review
 *     policy/<user>.json                  SHARED · one person's rules, layered over the contract
 *     runs/<user>.jsonl                   SHARED · one person's runs that say something no later one does (./reduce)
 *     vouches/<user>.jsonl                SHARED · one person's test passes, for CI's choice of tests (./select)
 *     evidence/<user>/<runtime>/          SHARED · what one person's runs observed, as a commit reduces it (./reduce): a file
 *                                                  a package, groups.jsonl (each list of tests that reached something),
 *                                                  runs.jsonl (those tests) and measured.jsonl (times, as statistics)
 *     <collection>/<user>/<file>.jsonl    SHARED · one person's annotations of a file: notes, … (./annotations)
 *     baseline.json                       SHARED · the dependency-capability baseline (derived, regenerated: ./audit)
 *     features/<feature>.json             SHARED · the feature ledger, a file a feature: what's been decided about it
 *                                                  (./ledger)
 *     versions.json                       SHARED · the exact version each dependency loads at, when no lockfile says
 *                                                  (the editor's: each range resolved a week old, kept until it changes)
 *     local/                              LOCAL  · this machine's alone, never committed:
 *       runs/<user>.jsonl                   runs too frequent or personal to share (an MCP server's tool calls)
 *       raw/<user>.jsonl                    each program's newest runs, an envelope a line: what runs/ is reduced from
 *       evidence/<user>/<env>/<file>.jsonl  every count of what its runs observed of a file (./evidence)
 *       evidence/<user>/<env>.jsonl         the tests and ways in whose latest run there reached code (./evidence)
 *       times/<user>/<env>/<program>.jsonl  each function's own time in a program's newest profiles (./reduce)
 *       samples/<file>.jsonl                value samples (a real value can hold secrets)
 *       traces/<file>.jsonl                 every run of a file kept here: its values as they were, the text it ran
 *                                             (never shared: a value can hold anything a run read — ./traces)
 *       …                                   caches and raw detail (CPU profiles, recorded results, parse caches)
 *
 * Designed for collaborators. Anything a person writes goes in a file only they write, named for them (`<kind>/<user>`),
 * so two people never edit the same file and a merge never conflicts; line files (`.jsonl`) also merge by line across
 * one person's branches. The few files everyone shares — the contract, the derived surfaces — are written sorted, one
 * entry a line, so unrelated changes touch different lines. Whatever is frequent, private (a recorded response can hold
 * secrets) or this machine's own goes under `local/`, which is the only thing `.gitignore` keeps out.
 *
 * Paths here are repo-relative, with `/`; a Node caller joins them to its root (./paths).
 *
 * Each file says what version of its shape it is, where a meaning can change (`VERSIONS`): a line file on each line, a
 * whole file once. A version changes only when a reader of the old one would misread the new; a new field or kind
 * doesn't change it. A reader skips a line of a version it doesn't know and refuses a whole file of one (it would
 * otherwise write over what it can't read), and a writer keeps the lines, kinds and fields it doesn't know.
 */

import { isEntry } from "@brianjenkins94/util/env";

/** silo's folder, at the repo root. */
export const SILO_DIR = ".silo";

/** What stays on this machine. */
export const LOCAL_DIR = `${SILO_DIR}/local`;

/** What `.silo/.gitignore` says: `/local/` stays on this machine; everything else goes in git. `!*` takes `.silo/` out
 *  from under the repository's own rules, since silo's file names follow what they're about: a feature named for
 *  coverage is `coverage-….json`, which a `coverage*.json` rule hides, and a note on `debug/tools.ts` is under a
 *  `debug/` a `[Dd]ebug/` rule hides. Anchored: a bare `local/` would also ignore any folder named `local` deeper down
 *  — `evidence/local/`, the evidence of a user named `local`. */
export const GITIGNORE = "!*\n/local/\n";

/** Lines silo seeded once and no longer means, taken out when it seeds: the unanchored `local/`. */
const RETIRED = new Set(["local/"]);

/** What `.silo/.gitattributes` says: line files merge line by line, keeping both sides. */
export const GITATTRIBUTES = "*.jsonl merge=union\n";

/** A safe file-name part: lowercase letters, digits, `.`, `_`, `-`. Undefined for nothing usable. */
export function slug(value: string): string | undefined {
	const result = value.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");

	return result === ""
		? undefined
		: result;
}

/** A user as a file name: their slug, or `local` when there's none. */
const userFile = (user: string): string => slug(user) ?? "local";

/** `existing` with `wanted`'s lines first, in their order, then a person's own lines, any line silo retired taken out; or
 *  undefined when none is missing and none retired, whatever their order. First, because both files' last matching line
 *  wins: `/local/` after `!*`, and a person's line after both still has its say. For seeding `.gitignore` and
 *  `.gitattributes` without dropping what a person added. */
export function withLines(existing: string, wanted: string): string | undefined {
	const lines = existing.split(/\r?\n/u);
	const kept = lines.filter((line) => !RETIRED.has(line.trim()));
	const ours = wanted.split("\n").filter((line) => line !== "");
	const have = new Set(kept.map((line) => line.trim()));

	if (ours.every((line) => have.has(line)) && kept.length === lines.length) {
		return undefined;
	}

	const text = [
		...ours,
		...kept.filter((line) => !ours.includes(line.trim()))
	].join("\n");

	return text.replace(/\n?$/u, "\n");
}

/** The contract: the rules people wrote and review. */
export const policyPath = (): string => `${SILO_DIR}/policy.json`;

/** One person's rules, layered over the contract. */
export const userPolicyPath = (user: string): string => `${SILO_DIR}/policy/${userFile(user)}.json`;

/** Every policy file — the contract and each person's — as a workspace glob, for a file watcher. */
export const POLICY_GLOB = `**/${SILO_DIR}/{policy.json,policy/*.json}`;

/** The exact version each dependency loads at, where no lockfile says — the editor's resolver: each range resolved to
 *  the newest version at least a week old, and kept until the range changes (a lockfile's way: shared, so every
 *  collaborator loads what the baseline was made from). */
export const versionsPath = (): string => `${SILO_DIR}/versions.json`;

/**
 * Who a run is evidence for. `shared` runs are committed — each user writes only their own file, and `*.jsonl
 * merge=union` keeps everyone's lines across branches, so collaborators never conflict — and they're the runs a
 * teammate sees. `local` runs stay on this machine (under `local/`): what's too frequent or too personal to put in
 * everyone's history, such as every call an MCP server's tools take.
 */
export type RunScope = "shared" | "local";

/** Where `user`'s vouches go (./select): committed, a file a person, merged by line as runs are. */
export const vouchesPath = (user: string): string => `${SILO_DIR}/vouches/${userFile(user)}.jsonl`;

/** Where everyone's vouches are. */
export const VOUCHES_DIR = `${SILO_DIR}/vouches`;

/** Where `user`'s run envelopes go: shared runs in `runs/`, local ones in `local/runs/`. */
export function runsPath(user: string, scope: RunScope = "shared"): string {
	return `${scope === "local"
		? LOCAL_DIR
		: SILO_DIR}/runs/${userFile(user)}.jsonl`;
}

/** Where `user`'s runs in an environment (`environmentKey`, ./evidence) keep what they observed of `file`: committed,
 *  what was seen (./evidence `stableOf`), so a run that behaves as the ones before changes nothing. */
export const evidencePathFor = (user: string, environmentKey: string, file: string): string => `${SILO_DIR}/evidence/${userFile(user)}/${environmentKey}/${file}.jsonl`;

// The tests and ways in whose latest run in an environment reached code there (./evidence `Reacher`), beside that
// environment's folder.
export const reachersPathFor = (user: string, environmentKey: string): string => `${SILO_DIR}/evidence/${userFile(user)}/${environmentKey}.jsonl`;

/** The same, on this machine only: every count, weight and run behind it, which change with each run. */
export const localEvidencePathFor = (user: string, environmentKey: string, file: string): string => `${LOCAL_DIR}/evidence/${userFile(user)}/${environmentKey}/${file}.jsonl`;

// The tests and ways in whose latest run in an environment reached code there, with the files each reached, beside that
// environment's folder on this machine.
export const localReachersPathFor = (user: string, environmentKey: string): string => `${LOCAL_DIR}/evidence/${userFile(user)}/${environmentKey}.jsonl`;

// `user`'s runs to share, every one as it ended, on this machine: what a commit reduces into runsPath (./reduce).
export const rawRunsPath = (user: string): string => `${LOCAL_DIR}/raw/${userFile(user)}.jsonl`;

// Where `user`'s profiled runs keep each function's own time, in <environment>/<program>.jsonl (./reduce).
export const localTimesDir = (user: string): string => `${LOCAL_DIR}/times/${userFile(user)}`;

// An environment, whatever its engine's version: what's shared is kept by it, so a new browser isn't a new tree.
export const runtimeOf = (environmentKey: string): string => environmentKey.replace(/-\d+(\.[^.]+)$/u, "$1");

// What's shared of `user`'s evidence in a runtime (./reduce): a file for each package, the lists of tests (groups), who's
// in them (runs), and the measurements (measured).
export const sharedEvidenceDir = (user: string, runtime: string): string => `${SILO_DIR}/evidence/${userFile(user)}/${runtime}`;

/** Where `user`'s annotations of `collection` (notes, …) on `file` go. */
export const annotationsPath = (collection: string, user: string, file: string): string => `${SILO_DIR}/${slug(collection) ?? "annotations"}/${userFile(user)}/${file}.jsonl`;

/** The dependency-capability baseline (./audit). */
export const baselinePath = (): string => `${SILO_DIR}/baseline.json`;

/** The feature ledger (./ledger): decisions about features, shared, a file a feature (`featurePath`), so a feature's
 *  history is its file's and two people deciding about two features never touch the same file. */
export const ledgerDir = (): string => `${SILO_DIR}/features`;

/** Where the feature `name`'s decision is kept: its name as a file name (`slug`). */
export const featurePath = (name: string): string => `${ledgerDir()}/${slug(name) ?? "feature"}.json`;

/** Where this machine keeps every run of `file` it has, values and all (./traces). */
export const localTracesPath = (file: string): string => `${LOCAL_DIR}/traces/${file}.jsonl`;

/** Where this machine keeps the value samples of `file` (./evidence). */
export const samplesPath = (file: string): string => `${LOCAL_DIR}/samples/${file}.jsonl`;

/** The version of each file's shape this silo writes and reads (the header). `policy.json` keeps
 *  its own as it always has (./policy); evidence and annotations name how their spans are made
 *  (`"key": "bablr1"`) instead. A file or line written before it had one is version 1. */
export const VERSIONS = {
	"features": 2,
	"baseline": 1,
	"runs": 1,
	"storedRuns": 2,
	"vouches": 1
} as const;

/** Whether `value` (a parsed line or file) is of `version` or none (written before versions): what a reader may read. */
export function readable(value: unknown, version: number): boolean {
	const stated = typeof value === "object" && value !== null
		? (value as { "version"?: unknown }).version
		: undefined;

	return stated === undefined || stated === version;
}

/** An error saying `file` is of a version this silo doesn't know, for a reader of a whole file to throw: it must not
 *  read it as its own, nor write over it. */
// eslint-disable-next-line ts/no-base-to-string -- A stated version is what the file holds, whatever its type, and the message shows it as written.
export const unreadable = (file: string, stated: unknown, version: number): Error => new Error(`${file} is version ${String(stated)}; this silo reads version ${String(version)}. Update silo to read or write it.`);

/** A whole file's parsed value, if it's of `version` or none; else it throws (`unreadable`). */
export function checked<Value>(file: string, value: Value, version: number): Value {
	if (!readable(value, version)) {
		throw unreadable(file, (value as { "version"?: unknown }).version, version);
	}

	return value;
}

/** `value` with its `version` first, the rest as it was (a field this silo doesn't know kept): what a writer writes. */
export function versioned<Value extends object>(value: Value, version: number): Value & { "version": number } {
	return {
		"version": version,
		...value,
		...{ "version": version }
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// Each person's files are their own, a folder per kind; machine-only files under local/.
	assert.equal(userPolicyPath("Ada L"), ".silo/policy/ada-l.json");
	assert.equal(vouchesPath(""), ".silo/vouches/local.jsonl", "no usable name: `local`");
	assert.equal(runsPath("ada"), ".silo/runs/ada.jsonl");
	assert.equal(versionsPath(), ".silo/versions.json");
	assert.equal(runsPath("ada", "local"), ".silo/local/runs/ada.jsonl");
	assert.equal(evidencePathFor("ada", "laptop.tsval.chromium-140.macos", "src/a.ts"), ".silo/evidence/ada/laptop.tsval.chromium-140.macos/src/a.ts.jsonl");
	assert.equal(annotationsPath("Notes", "ada", "src/a.ts"), ".silo/notes/ada/src/a.ts.jsonl");
	assert.equal(localTracesPath("src/a.ts"), ".silo/local/traces/src/a.ts.jsonl");
	assert.equal(POLICY_GLOB, "**/.silo/{policy.json,policy/*.json}");
	assert.deepEqual(GITIGNORE.split("\n").filter(Boolean), ["!*", "/local/"], "everything in git, /local/ out");

	// Seeding puts silo's lines first and keeps a person's after them.
	assert.equal(withLines("", GITIGNORE), "!*\n/local/\n");
	assert.equal(withLines("node_modules", GITIGNORE), "!*\n/local/\nnode_modules\n");
	assert.equal(withLines("!*\n/local/\n*.log\n", GITIGNORE), undefined, "nothing missing: nothing to write");

	// Before `!*`, `/local/` alone: `!*` goes in before it, not after, where it would let local/ back in.
	assert.equal(withLines("/local/\n*.log\n", GITIGNORE), "!*\n/local/\n*.log\n");

	// The unanchored `local/` silo once seeded is replaced, a person's lines kept.
	assert.equal(withLines("local/\n", GITIGNORE), "!*\n/local/\n");
	assert.equal(withLines("*.log\nlocal/\n", GITIGNORE), "!*\n/local/\n*.log\n");
	assert.equal(withLines("*.jsonl merge=union\n", GITATTRIBUTES), undefined);

	// A version: none is the first; another isn't this silo's to read.
	assert.ok(readable({ "test": "a" }, 1));
	assert.ok(readable({ "version": 1 }, 1));
	assert.ok(!readable({ "version": 2 }, 1));
	assert.match(unreadable(".silo/features/saving.json", 3, 2).message, /version 3; this silo reads version 2/u);
	assert.equal(featurePath("Say \"hi\" to Ada's notes"), ".silo/features/say-hi-to-ada-s-notes.json");
	assert.deepEqual(Object.keys(versioned({ "packages": {}, "version": 0, "later": true }, 1)), ["version", "packages", "later"]);
	assert.throws(() => checked(".silo/baseline.json", { "version": 2 }, 1), /baseline\.json is version 2/u);
}
