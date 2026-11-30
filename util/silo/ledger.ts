/**
 * silo — the feature ledger (pure, zero-dep): what's been decided about a program's features, kept beside its code in
 * `.silo/features/`, a file a feature (./layout `featurePath`: its name as a file name, the name itself inside), and the drift between those decisions and the code (silo README, *The feature ledger*). Code is
 * easy to add and hard to remove, and a decision that lives in a chat can't be checked; one written here can.
 *
 * Decisions only, not an inventory: a feature nobody decided about isn't in it. An entry is named by people (`"capability
 * engine"`); it says what it is by a way in's key (features.ts': `command|tsval.explore`), by `paths` (files or folders,
 * from the repository's root — most code worth deciding about is reached from a way in rather than being one), or both.
 * Its status: `planned` (decided, not built yet: its `tests` are what done means, ./work), `active` (kept on purpose,
 * `why`), `experiment` (`until` a date), `parked`, `stopped`, or `removed` (a tombstone: `in` the commit that removed it,
 * and the command that would `restore` it). Features are the unit of work (the user, 2026-11-29: "features are the unit,
 * derive the rest"): what's to do is ./work's, from this file, the runs and the drift, not written down beside it.
 *
 * Drift, each a finding with both ways out — change the code, or the decision — and the checks that need no reach:
 *   stopped but present      a stopped entry's way in or paths are still there
 *   removed but documented   a removed entry's id or paths are still named in a `.md`
 *   experiment expired       past its `until` (or without one)
 *   dead end                 a way in that leads nowhere: a command or view declared and never registered, a setting
 *                            its code never reads (its name nowhere in the code)
 *   stale entry              an entry that names nothing that's there
 *   lease expired            an active entry kept `until` a date that's passed: decide again
 *   unowned file             a code file no entry owns: none's `paths` hold it, and it isn't a test one names (decision
 *                            22: owned by declaration, not inferred). Tests, scripts and vendored code are code too.
 *   owned twice              a code file two entries' `paths` hold that coverage doesn't show each one's tests running:
 *                            a file is several features' if and only if real coverage says so (the user, 2026-11-22),
 *                            as the last run's reach has it (`owned.ran`); a test may be named by more
 *
 * Each is an error once it's quiet on its repository (the editor's since 2026-10-25: its `silo check` fails on any), and
 * what deleting an entry's feature would free is its price (`./cost`).
 */

import type { Price } from "./cost";
import type { Feature } from "./features";
import type { DeclarationGraph } from "./graph";
import { isEntry } from "@brianjenkins94/util/env";
import { priceOf } from "./cost";
import { withoutWayIn } from "./features";
import { includeByDefault } from "./history";
import { featurePath, unreadable, VERSIONS } from "./layout";

export type LedgerStatus = "planned" | "active" | "experiment" | "parked" | "stopped" | "removed";

export const STATUSES: LedgerStatus[] = ["planned", "active", "experiment", "parked", "stopped", "removed"];

/** One decision. `since` is stamped when its status is set. */
export interface LedgerEntry {
	"status": LedgerStatus;
	"why": string;
	/** Decisions still to make about it, each a question in words (the user, 2026-11-29, on NEXT.md: "Yes, delete it"):
	 *  where an open decision lives, so it's work (./work) on the feature it's about. Taken out once it's decided, into
	 *  its `why` or its docs. */
	"open"?: string[];
	"since": string;
	"key"?: string;
	/** A declared feature's (decision 21): what it's for, where it's told, its ways in, and
	 *  the tests it owns, beside the paths it owns. */
	"what"?: string;
	"docs"?: string;
	"ways"?: string[];
	"tests"?: string[];
	"paths"?: string[];
	/** The part of the program it's in (the user, 2026-11-29: "An area each"): one level above features, declared, and
	 *  held to what its tests run (`declaredDrift`'s `misplaced`), so it can't drift from the code unseen. */
	"area"?: string;
	"until"?: string;
	"in"?: string;
	"restore"?: string;
}

/** The ledger: each entry by its name. */
export type Ledger = Record<string, LedgerEntry>;

/** A way in as `features` finds it: its key, kind, id and which sides of it the code states. */
export interface FoundWay { "key": string; "facet": string; "id": string; "sides": string[] }

/** What the checks read of the repository. */
export interface DriftFacts {
	/** Today, `YYYY-MM-DD`. */
	"today": string;
	/** Its ways in, as they are now. */
	"ways": FoundWay[];
	/** Whether a path (a file or a folder, from the root) is there. */
	"exists": (path: string) => boolean;
	/** Its docs (`.md`) and its code, with their text. */
	"docs": { "file": string; "text": string }[];
	"code": { "file": string; "text": string }[];
	/** The repository's code files, from the root (`isOwnedCode`), each held to an owner. None: no file is held to one.
	 *  `ran`: for a code file, the test files whose tests ran it, from real coverage (./observed `ranByFile`, the last
	 *  run's reach): what lets several features own it. */
	"owned"?: { "files": string[]; "ran"?: Record<string, string[]> };
	/** For each feature, the statements its tests ran that few features' tests did, by the area of the feature whose code
	 *  they are (./observed `areaReach`, the last run's reach): where its tests say it belongs. */
	"areas"?: Record<string, Record<string, number>>;
}

export type DriftCheck = "stopped but present" | "removed but documented" | "experiment expired" | "dead end" | "stale entry" | "lease expired"
	// (declared features': declaredDrift)
	| "unplaced way in" | "gone way in" | "placed twice" | "missing path" | "empty feature" | "no area" | "misplaced"
	// (decision 22)
	| "unowned file" | "owned twice"
	// (./work's: a planned feature its tests show built)
	| "planned but built"
	// (the ledger's own files: ledgerFileDrift)
	| "unreadable feature" | "misnamed feature" | "named twice";

export interface Drift {
	"check": DriftCheck;
	/** The entry it's about (none for a dead end the ledger doesn't name). */
	"entry"?: string;
	"message": string;
	/** The two ways out: change the code, or change the decision. */
	"code": string;
	"decision": string;
}

/** Whether a file of the repository is code a feature must own: anything that runs or type-checks, tests, scripts and
 *  vendored code among it (decision 22); not what's installed or built, nor a tool's dot-folder. */
export function isOwnedCode(file: string): boolean {
	return /\.[cm]?[jt]sx?$/u.test(file) && !/(?:^|\/)(?:node_modules|dist)\/|(?:^|\/)\.[^/]+\//u.test(file);
}

/** Whether `file` is `path` or under it (a folder: `path` with or without its `/`). */
function holds(path: string, file: string): boolean {
	const bare = path.replace(/\/+$/u, "");

	return file === bare || file.startsWith(bare + "/");
}

/** The code files in `facts.owned` no live entry owns (by `paths`, or naming it a test), and those two entries' `paths`
 *  both hold that coverage doesn't show each one's tests running (`owned.ran`): by file. */
function ownership(ledger: Ledger, owned: NonNullable<DriftFacts["owned"]>): Drift[] {
	const live = Object.entries(ledger).filter(([, entry]) => entry.status !== "removed");
	const found: Drift[] = [];

	for (const file of owned.files.toSorted()) {
		const owners = live.filter(([, entry]) => (entry.paths ?? []).some((path) => holds(path, file))).map(([name]) => name).toSorted();
		const tested = live.some(([, entry]) => (entry.tests ?? []).some((path) => holds(path, file)));

		if (owners.length === 0 && !tested) {
			found.push({ "check": "unowned file", "message": `${file} is owned by no feature`, "code": "delete it, if nothing needs it", "decision": "name it in the `paths` of the feature it's part of (or the `tests` of the one it tests), or declare a feature for it" });
		} else if (owners.length > 1) {
			const ran = owned.ran?.[file] ?? [];
			const unshown = owners.filter((name) => !ran.some((test) => (ledger[name]!.tests ?? []).some((path) => holds(path, test))));

			if (unshown.length > 0) {
				found.push({ "check": "owned twice", "entry": owners[0], "message": `${file} is owned by ${owners.map((name) => `"${name}"`).join(" and ")}${ran.length === 0 ? ", and no test's coverage shows it run" : `, and no test of ${unshown.map((name) => `"${name}"`).join(" or ")} ran it`}`, "code": "split it, so each part is one feature's", "decision": "take it out of the `paths` of all but one, or show each one's tests running it in the last run's reach (`.silo/last-run/reach.json`)" });
			}
		}
	}

	return found;
}

/** A ledger's files: each by its path (`.silo/features/<feature>.json`) with its text. */
export type LedgerFiles = Iterable<readonly [string, string]>;

/** Where a feature's file says its version. */
const VERSION_KEY = "$version";

/** One feature's file read: its name and its entry, or why it isn't one. Of another version than this silo's, it throws
 *  (./layout `unreadable`): it mustn't be read as this silo's, nor written over. */
function readFeature(path: string, text: string): { "name": string; "entry": LedgerEntry } | string {
	let parsed: unknown;

	try {
		parsed = JSON.parse(text);
	} catch {
		return "it isn't JSON";
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return "it isn't an object";
	}

	const { [VERSION_KEY]: stated, "name": name, ...entry } = parsed as Record<string, unknown>;

	if (stated !== undefined && stated !== VERSIONS.features) {
		throw unreadable(path, stated, VERSIONS.features);
	}

	if (typeof name !== "string" || name === "") {
		return "it has no name";
	}

	return STATUSES.includes(entry["status"] as LedgerStatus) ? { "name": name, "entry": entry as unknown as LedgerEntry } : `its status isn't one of ${STATUSES.join(", ")}`;
}

/** The ledger in its `files` (`.silo/features/*.json`), each feature by its name; a file that isn't one, or names a
 *  feature another file already has, is left out (`ledgerFileDrift` says so). None: an empty ledger. */
export function parseLedger(files: LedgerFiles | undefined): Ledger {
	const ledger: Ledger = {};

	for (const [path, text] of [...files ?? []].toSorted(([one], [other]) => one.localeCompare(other))) {
		const read = readFeature(path, text);

		if (typeof read !== "string" && ledger[read.name] === undefined) {
			ledger[read.name] = read.entry;
		}
	}

	return Object.fromEntries(Object.entries(ledger).toSorted(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0)));
}

/** What's wrong with the ledger's files themselves:
 *   unreadable feature   a file under the folder that isn't a feature's decision (not JSON, no name, no status)
 *   misnamed feature     a feature's file isn't where its name says (`featurePath`): renamed, and not moved
 *   named twice          two files with one name: the second is left out */
export function ledgerFileDrift(files: LedgerFiles): Drift[] {
	const found: Drift[] = [];
	const seen = new Map<string, string>();

	for (const [path, text] of [...files].toSorted(([one], [other]) => one.localeCompare(other))) {
		const read = readFeature(path, text);

		if (typeof read === "string") {
			found.push({ "check": "unreadable feature", "message": `${path} isn't a feature's decision: ${read}`, "code": "nothing", "decision": "make it one (`name`, `status`, `why`, `since`), or take it out" });
		} else if (seen.has(read.name)) {
			found.push({ "check": "named twice", "entry": read.name, "message": `"${read.name}" is in ${seen.get(read.name)!} and ${path}`, "code": "nothing", "decision": "keep it in one" });
		} else {
			seen.set(read.name, path);

			if (path !== featurePath(read.name)) {
				found.push({ "check": "misnamed feature", "entry": read.name, "message": `${path} holds "${read.name}", whose file is ${featurePath(read.name)}`, "code": "nothing", "decision": `move it to ${featurePath(read.name)} (a feature's file is its name), or name it after the file` });
			}
		}
	}

	return found;
}

/** A feature's file as it's written: its version and name, then each field in one order (one this silo doesn't know
 *  after, sorted, kept as it was), so a change touches only the lines it changes. */
export function featureText(name: string, entry: LedgerEntry): string {
	const order: string[] = ["status", "why", "open", "since", "until", "what", "area", "docs", "key", "ways", "paths", "tests", "in", "restore"];
	const fields = [...order, ...Object.keys(entry).filter((field) => !order.includes(field)).toSorted()];

	return JSON.stringify({ [VERSION_KEY]: VERSIONS.features, "name": name, ...Object.fromEntries(fields.flatMap((field) => {
		const value = (entry as unknown as Record<string, unknown>)[field];

		return value === undefined ? [] : [[field, value]];
	})) }, undefined, 2) + "\n";
}

/** The ledger as files: each feature's path (`featurePath`) and its text (`featureText`). */
export function ledgerFiles(ledger: Ledger): Map<string, string> {
	return new Map(Object.entries(ledger).map(([name, entry]) => [featurePath(name), featureText(name, entry)]));
}

/** `ledger` with `name` set to `status` for `why` — `since` today when its status changes, kept when it doesn't — and any
 *  of `more` (its key, paths, until, in, restore) over what it had. */
export function withStatus(ledger: Ledger, name: string, status: LedgerStatus, why: string, today: string, more: Partial<Omit<LedgerEntry, "status" | "why" | "since">> = {}): Ledger {
	if (!STATUSES.includes(status)) {
		throw new Error(`"${status}" isn't a status: ${STATUSES.join(", ")}`);
	}

	if (status === "experiment" && (more.until ?? ledger[name]?.until) === undefined) {
		throw new Error("an experiment needs an `until`: the date it's decided by");
	}

	const before = ledger[name];
	const since = before?.status === status ? before.since : today;

	return { ...ledger, [name]: { ...before, ...more, "status": status, "why": why, "since": since } };
}

/** What a removed entry is still known by in prose: its way in's id, its paths, and their file names (when they're
 *  distinctive enough not to match words). */
/** Whether `text` says `name` as itself: not as the end of a longer path or name (`server-bridge.ts` for `bridge.ts`). */
function mentions(text: string, name: string): boolean {
	return new RegExp(`(?<![\\w./-])${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`, "u").test(text);
}

function namesOf(entry: LedgerEntry, others: ReadonlySet<string> = new Set()): string[] {
	const names = new Set<string>();

	if (entry.key !== undefined) {
		names.add(entry.key.slice(entry.key.indexOf("|") + 1));
	}

	for (const path of entry.paths ?? []) {
		const base = path.replace(/\/+$/u, "").split("/").at(-1) ?? "";

		// (a bare folder, `src`, is any doc's word; a file name, unless another file there has it now)
		if (path.includes("/") || base.includes(".")) {
			names.add(path);
		}

		if (base.includes(".") && base.length > 6 && !others.has(base)) {
			names.add(base);
		}
	}

	return [...names];
}

/** Whether `code` reads the setting `id`: its name whole, or its section and the rest (`getConfiguration("run").get(
 *  "liveRuns.interval")`). */
function reads(code: DriftFacts["code"], id: string): boolean {
	const quoted = (text: string): RegExp => new RegExp(`["'\`]${text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}["'\`]`, "u");
	const splits = id.split(".").map((_, index, parts) => [parts.slice(0, index).join("."), parts.slice(index).join(".")]).filter(([section]) => section !== "");

	return code.some(({ text }) => quoted(id).test(text) || splits.some(([section, rest]) => quoted(section).test(text) && quoted(rest).test(text)));
}

/** The drift between `ledger` and the repository, in the checks' order, then by entry. */
export function drift(ledger: Ledger, facts: DriftFacts): Drift[] {
	const keys = new Set(facts.ways.map((way) => way.key));
	const found: Drift[] = [];
	const present = (entry: LedgerEntry): string[] => [...entry.key !== undefined && keys.has(entry.key) ? [entry.key] : [], ...(entry.paths ?? []).filter((path) => facts.exists(path))];

	for (const [name, entry] of Object.entries(ledger).toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
		const there = present(entry);

		if (entry.status === "stopped" && there.length > 0) {
			found.push({ "check": "stopped but present", "entry": name, "message": `"${name}" was stopped (${entry.since}: ${entry.why}), and ${there.join(", ")} ${there.length === 1 ? "is" : "are"} still there`, "code": "remove it (`silo status` it removed, with where it went)", "decision": "set it active, parked or experiment, with why" });
		}

		if (entry.status === "removed") {
			const others = new Set(facts.code.map(({ file }) => file.split("/").at(-1) ?? ""));
			const named = facts.docs.flatMap(({ file, text }) => (namesOf(entry, others).some((each) => mentions(text, each)) ? [file] : []));

			if (named.length > 0) {
				found.push({ "check": "removed but documented", "entry": name, "message": `"${name}" was removed${entry.in === undefined ? "" : ` (${entry.in})`}, and ${named.join(", ")} still ${named.length === 1 ? "names" : "name"} it`, "code": "take it out of those docs", "decision": "restore it, if the docs are right" });
			}
		}

		if (entry.status === "experiment" && (entry.until === undefined || entry.until < facts.today)) {
			found.push({ "check": "experiment expired", "entry": name, "message": entry.until === undefined ? `"${name}" is an experiment with no end` : `"${name}" was an experiment until ${entry.until}`, "code": "remove it", "decision": "make it active (why it stays), or give it a later `until`" });
		}

		if (entry.status === "active" && entry.until !== undefined && entry.until < facts.today) {
			found.push({ "check": "lease expired", "entry": name, "message": `"${name}" was kept until ${entry.until} (${entry.why})`, "code": "remove it, then `silo status` it removed", "decision": "keep it a while longer (a later `until`), or for good (no `until`), with why" });
		}

		if (entry.status !== "removed" && entry.status !== "planned" && there.length === 0 && (entry.key !== undefined || (entry.paths ?? []).length > 0)) {
			found.push({ "check": "stale entry", "entry": name, "message": `"${name}" names ${[entry.key, ...entry.paths ?? []].filter((each) => each !== undefined).join(", ")}, and none of it is there`, "code": "nothing: the code went or moved", "decision": "set it removed (it went), or name where it is now" });
		}
	}

	const decided = new Set(Object.values(ledger).flatMap((entry) => (entry.key === undefined ? [] : [entry.key])));

	for (const way of facts.ways.toSorted((left, right) => left.key.localeCompare(right.key))) {
		if (decided.has(way.key)) {
			continue;
		}

		const declaredOnly = (way.facet === "command" || way.facet === "view") && way.sides.includes("declared") && !way.sides.includes("registered");

		if (declaredOnly || (way.facet === "setting" && !reads(facts.code, way.id))) {
			found.push({ "check": "dead end", "message": declaredOnly ? `${way.facet} ${way.id} is declared and never registered` : `setting ${way.id} is declared and its code never reads it`, "code": declaredOnly ? "register it, or take its declaration out" : "read it, or take its declaration out", "decision": `\`silo status\` it (key ${way.key}) with why it stays` });
		}
	}

	return facts.owned === undefined ? found : [...found, ...ownership(ledger, facts.owned)];
}

/** Whose a file is, by declaration: the live entries whose `paths` hold it, or that name it a test. One attribution of code
 *  to features, whatever runs show (decision 22): what's observed is compared with this, it doesn't stand in for it. */
export function ownersOf(ledger: Ledger, file: string): string[] {
	const live = Object.entries(ledger).filter(([, entry]) => entry.status !== "removed" && entry.status !== "stopped");
	const owners = live.filter(([, entry]) => (entry.paths ?? []).some((path) => holds(path, file))).map(([name]) => name);

	return owners.length > 0 ? owners : live.filter(([, entry]) => (entry.tests ?? []).some((path) => holds(path, file))).map(([name]) => name);
}

/** A feature as the ledger declares it, with its name. */
export type Declared = [string, Pick<LedgerEntry, "what" | "docs" | "ways" | "paths" | "tests">];

/** The features the ledger declares that own code now: an entry with any of `what`, `ways` and `tests`, not removed or
 *  stopped. Any other entry is a decision about code, not a feature's declaration. */
export function declaredFeatures(ledger: Ledger): Declared[] {
	return Object.entries(ledger).filter(([, entry]) => (entry.what !== undefined || entry.ways !== undefined || entry.tests !== undefined) && entry.status !== "removed" && entry.status !== "stopped");
}

/** Below this many statements its tests ran that few features' did, a feature's tests don't say where it belongs. */
export const FEW_TO_PLACE = 20;

/** A declared feature's area against where its tests reach (`reach`: by area, ./observed `areaReach`): none, while others
 *  have one; or another area's code run more than its own's. */
function placement(name: string, area: string | undefined, areas: boolean, reach: Record<string, number> | undefined): Drift[] {
	if (area === undefined) {
		return areas ? [{ "check": "no area", "entry": name, "message": `"${name}" is in no area`, "code": "nothing", "decision": "give it the `area` its tests run most of" }] : [];
	}

	const placed = Object.entries(reach ?? {}).filter(([where]) => where !== "(none)").sort(([one, many], [other, more]) => more - many || one.localeCompare(other));
	const total = placed.reduce((sum, [, count]) => sum + count, 0);
	const home = reach?.[area] ?? 0;
	const [most, count] = placed[0] ?? [];

	if (total < FEW_TO_PLACE || most === undefined || most === area || count! <= home) {
		return [];
	}

	return [{ "check": "misplaced", "entry": name, "message": `"${name}" is in ${area}, and its tests run more of ${most}'s code (${String(count)} statements few features' tests ran, to ${String(home)} of ${area}'s)`, "code": "test what it does with its own area's code, or move the code it runs to its area", "decision": `put it in ${most}, as its tests show (the last run's reach, \`.silo/last-run/reach.json\`)` }];
}

/** The declared features' drift from the code, their own first, then the ways in none owns (decision 21: the ledger's are
 *  the source of truth). A repository that declares none isn't held to them.
 *   unplaced way in    a way in no feature owns: new code, or one missed
 *   gone way in        a feature owns a key that isn't found: the code went, moved or was renamed
 *   placed twice       a key two features own
 *   missing path       a feature's path or test that isn't there
 *   empty feature      one that owns no way in and no path: nothing says what it is
 *  A planned feature isn't held to the first three: its code isn't there yet (what it names is where it'll be).
 *   no area            once a feature names its `area`, one that doesn't
 *   misplaced          one whose tests run more of another area's code than of its own (`facts.areas`; a feature
 *                      whose tests ran fewer than FEW such statements isn't told by them) */
export function declaredDrift(ledger: Ledger, facts: Pick<DriftFacts, "ways" | "exists" | "areas">): Drift[] {
	const declared = declaredFeatures(ledger);
	const found: Drift[] = [];
	const keys = new Set(facts.ways.map((way) => way.key));
	const areas = declared.some(([name]) => ledger[name]!.area !== undefined);
	const owners = new Map<string, string[]>();

	if (declared.length === 0) {
		return [];
	}

	for (const [name, feature] of declared) {
		const where = `"${name}"`;
		const planned = ledger[name]!.status === "planned";

		for (const key of feature.ways ?? []) {
			owners.set(key, [...owners.get(key) ?? [], where]);

			if (!keys.has(key) && !planned) {
				found.push({ "check": "gone way in", "entry": name, "message": `${where} owns ${key}, and no way in has that key`, "code": "nothing: it went, moved or was renamed", "decision": "take it out of the feature, or put the key it has now" });
			}
		}

		for (const path of [...feature.paths ?? [], ...feature.tests ?? []]) {
			if (!facts.exists(path) && !planned) {
				found.push({ "check": "missing path", "entry": name, "message": `${where} names ${path}, and it isn't there`, "code": "nothing: it went or moved", "decision": "take it out of the feature, or name where it is now" });
			}
		}

		if ((feature.ways ?? []).length === 0 && (feature.paths ?? []).length === 0 && !planned) {
			found.push({ "check": "empty feature", "entry": name, "message": `${where} owns no way in and no path`, "code": "nothing", "decision": "give it its ways in or its own files, or take it out" });
		}

		found.push(...placement(name, ledger[name]!.area, areas, facts.areas?.[name]));
	}

	for (const [key, those] of owners) {
		if (those.length > 1) {
			found.push({ "check": "placed twice", "message": `${key} is owned by ${those.join(" and ")}`, "code": "nothing", "decision": "keep it in the one it serves" });
		}
	}

	for (const way of facts.ways.toSorted((left, right) => left.key.localeCompare(right.key))) {
		if (!owners.has(way.key)) {
			found.push({ "check": "unplaced way in", "message": `${way.facet} ${way.id || way.key} is in no feature of the ledger (key ${way.key})`, "code": "take it out, if nothing needs it", "decision": "put its key in the `ways` of the feature it serves (.silo/features/), or in a new one" });
		}
	}

	return found;
}

/** The ledger with a removal taken out of the other live features declaring what it took (the change passes its own
 *  `silo check`): the `keys`, and the `paths` and what's in them, out of their `ways`, `paths` and `tests`. One left owning
 *  nothing went with it: removed too, saying so. */
export function withoutRemoved(ledger: Ledger, name: string, keys: string[], paths: string[], today: string): Ledger {
	const gone = (path: string): boolean => paths.some((each) => path === each || path.startsWith(each.replace(/\/+$/u, "") + "/"));
	let kept = ledger;

	for (const [other, entry] of declaredFeatures(ledger) as [string, LedgerEntry][]) {
		const ways = (entry.ways ?? []).filter((key) => !keys.includes(key));
		const owned = (entry.paths ?? []).filter((path) => !gone(path));
		const tests = (entry.tests ?? []).filter((path) => !gone(path));

		if (other !== name && (ways.length !== (entry.ways ?? []).length || owned.length !== (entry.paths ?? []).length || tests.length !== (entry.tests ?? []).length)) {
			const narrowed: LedgerEntry = { ...entry, ...entry.ways === undefined ? {} : { "ways": ways }, ...entry.paths === undefined ? {} : { "paths": owned }, ...entry.tests === undefined ? {} : { "tests": tests } };

			kept = ways.length === 0 && owned.length === 0 ? withStatus({ ...kept, [other]: entry }, other, "removed", `went with "${name}": it owned nothing else`, today) : { ...kept, [other]: narrowed };
		}
	}

	return kept;
}

/** Whether a feature other than `name` owns a file (its `paths`, not removed or stopped), for what taking `name` out frees
 *  (./cost `priceOf`). A feature the way in `key` is of isn't another: the rest of its code is priced by its ways in. */
export function ownedByOthers(ledger: Ledger, name: string, key?: string): (file: string) => boolean {
	const paths = Object.entries(ledger).filter(([other, entry]) => other !== name && entry.status !== "removed" && entry.status !== "stopped" && (key === undefined || (entry.key !== key && entry.ways?.includes(key) !== true))).flatMap(([, entry]) => entry.paths ?? []);
	const known = new Map<string, boolean>();

	return (file) => {
		const owned = known.get(file) ?? paths.some((path) => holds(path, file));

		known.set(file, owned);

		return owned;
	};
}

/** What taking a feature out is (what the editor shows on a way in, for a person to carry out): the files only it reaches, to delete, with those of
 *  its paths that aren't code (a workflow, a page, a migration) and nothing that stays names; its manifests without it;
 *  the ledger with its tombstone; and what's left by hand — its code in files it shares, its other files something that
 *  stays names (`kept`, and what names each: none for a package.json or a migration, never deleted), where its way in is stated in code,
 *  the docs naming it. `nothing` when there's nothing to take out on its own (its code shares
 *  files, no manifest declares it): then no tombstone either, for what's still there. */
export interface Removal {
	"nothing": boolean;
	"price": Price;
	"files": string[];
	"manifests": { "file": string; "text": string }[];
	"byHand": string[];
	"kept": { "file": string; "by": string[] }[];
	"registrations": string[];
	"docs": string[];
	/** The ledger after it: the feature removed (a tombstone), and what it took out of the others' (`ledgerFiles` writes it). */
	"ledger": Ledger;
	"restore"?: string;
}

/** What a removal never deletes: a manifest, and a migration — what it did where it ran stays done, so undoing it is another. */
const NEVER = /(?:^|\/)(?:package\.json$|migrations\/)/u;

/** Of a removal's own files that aren't code (`candidates`), which go and which something staying names, by path or file
 *  name: named by one that stays itself counts, so it's settled until none changes. What's named by a doc or by `.silo/`
 *  goes: those are said, and the ledger's own. A name put together as the program runs isn't seen. */
function uncoded(candidates: string[], going: string[], tracked: string[], textOf: (file: string) => string | undefined): { "files": string[]; "kept": { "file": string; "by": string[] }[] } {
	const gone = new Set([...going, ...candidates]);
	const kept = new Map<string, string[]>();
	const keep = (file: string, by: string[]): void => {
		gone.delete(file);
		kept.set(file, by);
	};

	for (const file of candidates.filter((each) => NEVER.test(each))) {
		keep(file, []);
	}

	for (let settled = false; !settled;) {
		settled = true;

		for (const file of candidates.filter((each) => gone.has(each))) {
			const name = new RegExp(`(?<![\\w-])${file.split("/").at(-1)!.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w-])`, "u");
			const by = tracked.filter((each) => !gone.has(each) && !each.endsWith(".md") && !each.startsWith(".silo/") && name.test(textOf(each) ?? ""));

			if (by.length > 0) {
				keep(file, by);
				settled = false;
			}
		}
	}

	return { "files": candidates.filter((file) => gone.has(file)), "kept": [...kept].map(([file, by]) => ({ "file": file, "by": by })) };
}

/** Plan taking out `name` — a ledger entry, or a way in's `key` — and/or `paths`, against the program as it is: its
 *  `tracked` files (git's), read by `textOf`, at commit `head` (what restores it). */
export function removalOf(input: { "name": string; "why": string; "key"?: string; "paths": string[]; "ledger": Ledger; "features": ReadonlyMap<string, Feature>; "graph": DeclarationGraph; "tracked": string[]; "textOf": (file: string) => string | undefined; "head": string; "today": string }): Removal {
	const { name, key, paths, features, graph, tracked, textOf } = input;
	const roots = [...features.values()].flatMap((feature) => feature.roots);
	const price = priceOf(graph, roots, { "roots": key === undefined ? [] : features.get(key)?.roots ?? [], "paths": paths }, textOf, ownedByOthers(input.ledger, name, key));
	const whole = new Set(price.files);
	// (its code in a file it shares: what deleting can't do alone)
	const byHand = price.declarations.filter((id) => !whole.has(id.slice(0, id.indexOf("#"))));
	// (and where its way in is stated in code — a registration in a file something else needs too)
	const registrations = [...new Set((key === undefined ? [] : features.get(key)?.ranges ?? []).map((range) => range.file))].filter((file) => !whole.has(file) && !/(^|\/)package\.json$/u.test(file));
	const manifests = key === undefined ? [] : tracked.filter((each) => /(^|\/)package\.json$/u.test(each) && includeByDefault(each)).flatMap((file) => {
		const text = textOf(file);
		const without = text === undefined ? undefined : withoutWayIn(text, key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1));

		return without === undefined ? [] : [{ "file": file, "text": without }];
	});
	// (the tests only it names go with it: nothing else runs them)
	const claimed = (file: string): boolean => Object.entries(input.ledger).some(([other, entry]) => other !== name && entry.status !== "removed" && entry.status !== "stopped" && [...entry.paths ?? [], ...entry.tests ?? []].some((path) => holds(path, file)));
	const tests = tracked.filter((file) => (input.ledger[name]?.tests ?? []).some((path) => holds(path, file)) && !claimed(file));
	// (its files the graph doesn't read: a workflow, a page, a migration)
	const others = uncoded(tracked.filter((file) => !isOwnedCode(file) && !price.files.includes(file) && !tests.includes(file) && paths.some((path) => holds(path, file)) && !claimed(file)), [...price.files, ...tests], tracked, textOf);
	const files = [...new Set([...price.files, ...tests, ...others.files])];
	const nothing = files.length === 0 && manifests.length === 0;
	const restore = files.length === 0 ? undefined : `git checkout ${input.head} -- ${files.join(" ")}`;
	const named = [key?.slice(key.indexOf("|") + 1), ...paths, ...files].filter((each): each is string => each !== undefined && each !== "");
	const docs = tracked.filter((file) => file.endsWith(".md") && named.some((each) => mentions(textOf(file) ?? "", each)));
	const entry = input.ledger[name];
	const ledger = nothing ? input.ledger : withStatus(withoutRemoved(input.ledger, name, key === undefined ? [] : [key], [...paths, ...files], input.today), name, "removed", input.why || entry?.why || "removed", input.today, { ...key === undefined ? {} : { "key": key }, "paths": [...new Set([...paths, ...files])], ...restore === undefined ? {} : { "restore": restore } });

	return { "nothing": nothing, "price": price, "files": files, "manifests": manifests, "byHand": byHand, "kept": others.kept, "registrations": registrations, "docs": docs, "ledger": ledger, ...restore === undefined ? {} : { "restore": restore } };
}

if (isEntry(import.meta)) {
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const today = "2026-10-23";
		const files = new Set(["src/engine/index.ts", "src/old.ts"]);
		const facts: DriftFacts = {
			"today": today,
			"ways": [
				{ "key": "command|tsval.explore", "facet": "command", "id": "tsval.explore", "sides": ["declared", "registered"] },
				{ "key": "command|ghost", "facet": "command", "id": "ghost", "sides": ["declared"] },
				{ "key": "setting|run.liveRuns.interval", "facet": "setting", "id": "run.liveRuns.interval", "sides": [] },
				{ "key": "setting|run.unread", "facet": "setting", "id": "run.unread", "sides": [] }
			],
			"exists": (path) => files.has(path) || [...files].some((file) => file.startsWith(path + "/")),
			"docs": [{ "file": "RUNNING.md", "text": "Run with Inputs (editor.runWithInputs) went." }, { "file": "README.md", "text": "nothing here" }],
			"code": [{ "file": "src/live.ts", "text": "vscode.workspace.getConfiguration(\"run\").get(\"liveRuns.interval\", 5)" }]
		};
		let ledger: Ledger = {};

		ledger = withStatus(ledger, "capability engine", "stopped", "records move into the run ledger first", today, { "paths": ["src/engine"] });
		ledger = withStatus(ledger, "Run with Inputs", "removed", "the margin's Mock replaced it", today, { "key": "command|editor.runWithInputs", "in": "9482074" });
		ledger = withStatus(ledger, "explore", "experiment", "agents exploring orderings", today, { "key": "command|tsval.explore", "until": "2026-10-01" });
		ledger = withStatus(ledger, "gone", "parked", "later", today, { "paths": ["src/nowhere.ts"] });

		assert.deepEqual(drift(ledger, facts).map((each) => [each.check, each.entry ?? each.message]), [
			["removed but documented", "Run with Inputs"],
			["stopped but present", "capability engine"],
			["experiment expired", "explore"],
			["stale entry", "gone"],
			["dead end", "command ghost is declared and never registered"],
			["dead end", "setting run.unread is declared and its code never reads it"]
		]);
		// A planned feature's code isn't there yet: nothing of it is stale, missing or gone.
		const planned = withStatus(ledger, "subtracting", "planned", "next", today, { "what": "Subtracts.", "paths": ["src/subtract.ts"], "tests": ["test/subtract.test.mjs"], "ways": ["command|subtract"] });

		assert.deepEqual(drift(planned, facts).filter((each) => each.entry === "subtracting"), []);
		assert.deepEqual(declaredDrift(planned, { "ways": facts.ways, "exists": facts.exists }).filter((each) => each.entry === "subtracting"), []);
		assert.deepEqual(declaredDrift(withStatus(planned, "subtracting", "active", "built", today), { "ways": facts.ways, "exists": facts.exists }).filter((each) => each.entry === "subtracting").map((each) => each.check), ["gone way in", "missing path", "missing path"], "once active, it is");
		// (the order: entries by name, each's checks; then dead ends by key)
		assert.deepEqual(drift(ledger, facts).map((each) => each.entry ?? each.check), ["Run with Inputs", "capability engine", "explore", "gone", "dead end", "dead end"]);
		// A decision names a dead end: it's no longer one.
		assert.equal(drift(withStatus(ledger, "ghost", "active", "a command for agents only", today, { "key": "command|ghost" }), facts).filter((each) => each.message.includes("ghost")).length, 0);
		// `since` stays while the status does; the written ledger is sorted and stable.
		assert.equal(withStatus(ledger, "gone", "parked", "later still", "2026-11-01")["gone"].since, today);
		assert.equal(withStatus(ledger, "gone", "stopped", "no", "2026-11-01")["gone"].since, "2026-11-01");
		assert.deepEqual(Object.keys(parseLedger(ledgerFiles(ledger))), ["Run with Inputs", "capability engine", "explore", "gone"]);
		assert.deepEqual([...ledgerFiles(ledger).keys()], [".silo/features/capability-engine.json", ".silo/features/run-with-inputs.json", ".silo/features/explore.json", ".silo/features/gone.json"]);
		assert.throws(() => withStatus({}, "x", "experiment", "try", today), /until/u);
		assert.throws(() => withStatus({}, "x", "maybe" as LedgerStatus, "?", today), /isn't a status/u);
		assert.deepEqual(parseLedger([[".silo/features/x.json", "not json"]]), {});
		assert.deepEqual(parseLedger(undefined), {});

		// A file: its version and name first; a field this silo doesn't know kept, after those it does; another version refused.
		const odd = featureText("x", { "status": "active", "why": "w", "since": "2026-11-25", "owner": "ada", "ways": ["command|x"] } as LedgerEntry);
		assert.ok(odd.startsWith('{\n  "$version": 2,\n  "name": "x",'));
		assert.deepEqual(Object.keys(parseLedger([[".silo/features/x.json", odd]])["x"]!), ["status", "why", "since", "ways", "owner"]);
		assert.throws(() => parseLedger([[".silo/features/x.json", '{ "$version": 3, "name": "x", "status": "active" }']]), /x\.json is version 3/u);
		// The files themselves: one that isn't a decision, one where its name doesn't say, one name twice (the first kept).
		const featureFiles: [string, string][] = [[".silo/features/x.json", odd], [".silo/features/y.json", featureText("x", { "status": "parked", "why": "w", "since": today })], [".silo/features/old-name.json", featureText("New name", { "status": "active", "why": "w", "since": today })], [".silo/features/notes.txt.json", "{}"]];
		assert.deepEqual(ledgerFileDrift(featureFiles).map((each) => [each.check, each.message]), [
			["unreadable feature", ".silo/features/notes.txt.json isn't a feature's decision: it has no name"],
			["misnamed feature", ".silo/features/old-name.json holds \"New name\", whose file is .silo/features/new-name.json"],
			["named twice", "\"x\" is in .silo/features/x.json and .silo/features/y.json"]
		]);
		assert.equal(parseLedger(featureFiles)["x"]!.status, "active");
		// A lease: kept until a date — once it's passed, decide again.
		assert.deepEqual(drift(withStatus({}, "export", "active", "kept a while", today, { "paths": ["src/old.ts"], "until": "2026-10-01" }), facts).map((each) => each.check), ["lease expired", "dead end", "dead end"]);
		assert.deepEqual(drift(withStatus({}, "export", "active", "kept a while", today, { "paths": ["src/old.ts"], "until": "2027-01-01" }), facts).map((each) => each.check), ["dead end", "dead end"]);
		// Ownership (decision 22): every code file is one feature's, or a test one names.
		const owning = withStatus(withStatus(withStatus({}, "engine", "active", "core", today, { "paths": ["src/engine"] }), "both", "active", "core", today, { "paths": ["src/engine/index.ts"] }), "gone", "removed", "out", today, { "paths": ["src/old.ts"] });
		const tested: Ledger = { ...owning, "engine": { ...owning["engine"], "tests": ["test/engine.test.ts"] } };
		const owned = { "files": ["src/engine/index.ts", "src/engine/run.ts", "src/old.ts", "test/engine.test.ts"] };

		assert.deepEqual(drift(tested, { ...facts, "ways": [], "owned": owned }).filter((each) => each.check === "unowned file" || each.check === "owned twice").map((each) => [each.check, each.message]), [
			["owned twice", "src/engine/index.ts is owned by \"both\" and \"engine\", and no test's coverage shows it run"],
			["unowned file", "src/old.ts is owned by no feature"]
		]);
		// Several owners when the last run's reach shows each one's tests running the file.
		const twice = (ran: Record<string, string[]>): string[] => drift({ ...tested, "both": { ...tested["both"], "tests": ["test/both.mjs"] } }, { ...facts, "ways": [], "owned": { ...owned, "files": [...owned.files, "test/both.mjs"], "ran": ran } }).filter((each) => each.check === "owned twice").map((each) => each.message);

		assert.deepEqual(twice({ "src/engine/index.ts": ["test/both.mjs", "test/engine.test.ts"] }), []);
		assert.deepEqual(twice({ "src/engine/index.ts": ["test/both.mjs"] }), ["src/engine/index.ts is owned by \"both\" and \"engine\", and no test of \"engine\" ran it"]);
		// What's installed, built or a tool's isn't code to own.
		assert.deepEqual(["src/a.ts", "test/a.test.mjs", "pkg/vendor/x.js", "a.d.ts", "src/a.css", "node_modules/x/i.js", "pkg/dist/i.js", ".refs/main/a.ts", ".github/x.mjs"].filter(isOwnedCode), ["src/a.ts", "test/a.test.mjs", "pkg/vendor/x.js", "a.d.ts"]);
		// (a removed entry owns nothing; a test named is owned)
		assert.deepEqual(drift(owning, { ...facts, "ways": [], "owned": { ...owned, "files": ["test/engine.test.ts"] } }).map((each) => each.message), ["test/engine.test.ts is owned by no feature"]);
		// What another feature owns isn't a removal's, whatever reaches it: not by the paths, nor by its reach — but the rest of
		// the feature its way in is of is priced by its ways in.
		const owners = ownedByOthers({ "Log": { "status": "active", "why": "w", "since": today, "paths": ["src/log.ts", "lib"] }, "Gone": { "status": "removed", "why": "w", "since": today, "paths": ["src/gone.ts"] }, "Mail": { "status": "active", "why": "w", "since": today, "ways": ["command|mail"], "paths": ["src/mail.ts"] } }, "Switch", "command|mail");

		assert.deepEqual(["src/log.ts", "lib/a.ts", "src/gone.ts", "src/mail.ts", "src/free.ts"].map(owners), [true, true, false, false, false]);
		const logged: DeclarationGraph = { "fingerprints": new Map([["src/switch.ts#on", "1"], ["src/log.ts#log", "2"], ["src/only.ts#one", "3"]]), "nodes": () => [], "edges": (id) => (id === "src/switch.ts#on" ? ["src/log.ts#log", "src/only.ts#one"] : []) };

		assert.deepEqual(removalOf({ "name": "Switch", "why": "gone", "paths": ["src/switch.ts"], "ledger": { "Switch": { "status": "active", "why": "w", "since": today, "paths": ["src/switch.ts"] }, "Log": { "status": "active", "why": "w", "since": today, "paths": ["src/log.ts"] } }, "features": new Map(), "graph": logged, "tracked": ["src/switch.ts", "src/log.ts", "src/only.ts"], "textOf": () => "", "head": "abc1234", "today": today }).files, ["src/only.ts", "src/switch.ts"]);
		// A removal's files that aren't code: those nothing staying names go — but a package.json, a migration, or one another owns.
		const texts: Record<string, string> = { "rules.txt": "", ".github/workflows/weekly.yml": "run: node weekly (see weekly.yml)", ".github/workflows/ci.yml": "uses: ./.github/workflows/shared.yml", ".github/workflows/shared.yml": "run: cat rules.txt", "both.sql": "", "pkg/package.json": "{}", "pkg/migrations/0001.sql": "", "README.md": ".github/workflows/weekly.yml runs weekly", ".silo/features/weekly.json": "weekly.yml" };
		const noCode: DeclarationGraph = { "fingerprints": new Map(), "nodes": () => [], "edges": () => [] };
		const taking = (owned: string[]): Removal => removalOf({ "name": "weekly", "why": "gone", "paths": owned, "ledger": { "weekly": { "status": "active", "why": "w", "since": today, "what": "W.", "paths": owned }, "other": { "status": "active", "why": "w", "since": today, "what": "O.", "paths": ["both.sql"] } }, "features": new Map(), "graph": noCode, "tracked": Object.keys(texts), "textOf": (file) => texts[file], "head": "abc1234", "today": today });
		const weekly = taking([".github/workflows/weekly.yml"]);

		assert.deepEqual([weekly.nothing, weekly.files, weekly.docs, weekly.restore], [false, [".github/workflows/weekly.yml"], ["README.md"], "git checkout abc1234 -- .github/workflows/weekly.yml"]);
		assert.equal(weekly.ledger["weekly"]!.status, "removed");
		// (rules.txt is named by shared.yml, which ci.yml keeps: both stay)
		const shared = taking([".github/workflows/shared.yml", "rules.txt", "both.sql", "pkg"]);

		assert.deepEqual([shared.nothing, shared.files], [true, []]);
		assert.deepEqual(shared.kept.toSorted((left, right) => left.file.localeCompare(right.file)), [{ "file": ".github/workflows/shared.yml", "by": [".github/workflows/ci.yml"] }, { "file": "pkg/migrations/0001.sql", "by": [] }, { "file": "pkg/package.json", "by": [] }, { "file": "rules.txt", "by": [".github/workflows/shared.yml"] }]);
		assert.equal(shared.ledger["weekly"]!.status, "active");
		// (and once shared.yml goes with it, so does what only it named)
		delete texts[".github/workflows/ci.yml"];
		assert.deepEqual(taking([".github/workflows/shared.yml", "rules.txt"]).files, ["rules.txt", ".github/workflows/shared.yml"]);
		// Whose a file is: by its paths, a test by who names it, nobody's when removed or undeclared.
		assert.deepEqual(ownersOf(tested, "src/engine/run.ts"), ["engine"]);
		assert.deepEqual(ownersOf(tested, "src/engine/index.ts").toSorted(), ["both", "engine"]);
		assert.deepEqual(ownersOf(tested, "test/engine.test.ts"), ["engine"]);
		assert.deepEqual(ownersOf(tested, "src/old.ts"), []);
		// Declared features: their ways placed, their paths and tests checked, a key two own placed twice; a removed one owns
		// nothing, an entry that's only a decision isn't a feature, and a repository declaring none isn't held to them.
		const declaring: Ledger = {
			"Notes on code": { "status": "active", "why": "w", "since": today, "what": "Notes.", "ways": ["command|notes.add", "hub request|git.commit"], "paths": ["src/git"], "tests": ["test/notes.test.ts"] },
			"Commit": { "status": "active", "why": "w", "since": today, "what": "Commit.", "ways": ["hub request|git.commit", "command|commit.gone"] },
			"Pull": { "status": "active", "why": "w", "since": today, "what": "Pull." },
			"Old notes": { "status": "removed", "why": "w", "since": today, "ways": ["command|fresh"] },
			"a decision": { "status": "parked", "why": "w", "since": today, "paths": ["src/elsewhere"] }
		};
		const declaredWays: FoundWay[] = [
			{ "key": "command|notes.add", "facet": "command", "id": "notes.add", "sides": ["declared", "registered"] },
			{ "key": "hub request|git.commit", "facet": "hub request", "id": "git.commit", "sides": [] },
			{ "key": "command|fresh", "facet": "command", "id": "fresh", "sides": ["registered"] }
		];

		assert.deepEqual(declaredFeatures(declaring).map(([name]) => name), ["Notes on code", "Commit", "Pull"]);
		assert.deepEqual(declaredDrift(declaring, { "ways": declaredWays, "exists": (path) => path === "src/git" }).map((each) => [each.check, each.entry ?? each.message]), [
			["missing path", "Notes on code"],
			["gone way in", "Commit"],
			["empty feature", "Pull"],
			["placed twice", "hub request|git.commit is owned by \"Notes on code\" and \"Commit\""],
			["unplaced way in", "command fresh is in no feature of the ledger (key command|fresh)"]
		]);
		assert.deepEqual(declaredDrift({ "a decision": declaring["a decision"]! }, { "ways": declaredWays, "exists": () => false }), []);
		// Areas: once one feature names its area, each needs one; one whose tests run more of another area's code than of its
		// own is misplaced, unless they ran too little to tell.
		const placed = (areas: Record<string, Record<string, number>>, notes: string | null = "Writing"): string[][] => declaredDrift({
			"Notes": { "status": "active", "why": "w", "since": today, "what": "N.", "paths": ["src/notes.ts"], ...notes === null ? {} : { "area": notes } },
			"Git": { "status": "active", "why": "w", "since": today, "what": "G.", "paths": ["src/git.ts"], "area": "Sharing" }
		}, { "ways": [], "exists": () => true, "areas": areas }).map((each) => [each.check, each.message]);

		assert.deepEqual(placed({ "Notes": { "Writing": 25, "Sharing": 5 }, "Git": { "Sharing": 30 } }), []);
		assert.deepEqual(placed({ "Notes": { "Writing": 5, "Sharing": 25, "(none)": 90 } }), [["misplaced", "\"Notes\" is in Writing, and its tests run more of Sharing's code (25 statements few features' tests ran, to 5 of Writing's)"]]);
		assert.deepEqual(placed({ "Notes": { "Writing": 2, "Sharing": 15 } }), [], "too few to tell");
		assert.deepEqual(placed({ "Notes": { "Writing": 20, "Sharing": 20 } }), [], "as many is its own");
		assert.deepEqual(placed({}, null), [["no area", "\"Notes\" is in no area"]]);
		assert.deepEqual(declaredDrift({ "Notes": { "status": "active", "why": "w", "since": today, "what": "N.", "paths": ["src/notes.ts"] } }, { "ways": [], "exists": () => true }), [], "a ledger with no areas isn't held to them");
		// A removal out of what else declares it: narrowed, or removed too when it owned nothing else; tests by what they're in.
		const narrowed = withoutRemoved({
			"Gone": { "status": "active", "why": "w", "since": today, "what": "G.", "ways": ["view|a"], "paths": ["src/a.ts"] },
			"Kept": { "status": "active", "why": "w", "since": today, "what": "K.", "ways": ["view|a", "command|b"], "paths": ["src/z/index.ts", "src/k.ts"], "tests": ["src/z/z.test.ts"] },
			"Only": { "status": "active", "why": "w", "since": today, "what": "O.", "paths": ["src/z"] },
			"Else": { "status": "active", "why": "w", "since": today, "what": "E.", "ways": ["command|e"] },
			"Tombstone": { "status": "removed", "why": "w", "since": today, "ways": ["view|a"] }
		}, "Gone", ["view|a"], ["src/a.ts", "src/z"], "2026-12-01");

		assert.deepEqual(narrowed["Gone"]?.ways, ["view|a"]);
		assert.deepEqual([narrowed["Kept"]?.ways, narrowed["Kept"]?.paths, narrowed["Kept"]?.tests], [["command|b"], ["src/k.ts"], []]);
		assert.deepEqual([narrowed["Only"]?.status, narrowed["Only"]?.why, narrowed["Only"]?.since], ["removed", "went with \"Gone\": it owned nothing else", "2026-12-01"]);
		assert.deepEqual(narrowed["Else"]?.ways, ["command|e"]);
		assert.deepEqual(narrowed["Tombstone"]?.ways, ["view|a"]);
		// A removed entry's docs: said as itself, not as the end of another name, nor a bare folder, nor a name another file has.
		const gone = withStatus({}, "proto", "removed", "out", today, { "paths": ["src", "src/bridge.ts", "src/canary.ts", "src/stub.ts"] });
		const documents = (text: string): number => drift(gone, { ...facts, "ways": [], "docs": [{ "file": "a.md", text }], "code": [{ "file": "extensions/canary.ts", "text": "" }] }).filter((each) => each.check === "removed but documented").length;

		assert.equal(documents("src/ holds server-bridge.ts, and extensions/canary.ts is canary.ts"), 0);
		assert.equal(documents("packages/hub/src/stub.ts"), 0);
		assert.equal(documents("see src/stub.ts"), 1);
		assert.equal(documents("see `stub.ts`"), 1);
		assert.equal(documents("the old bridge.ts"), 1);
	})();
}
