/**
 * silo — runtime evidence (pure, zero-dep): what running a program teaches about its code, in the shape silo keeps it.
 *
 * A run is evidence about one version of the code in one environment. Its ENVELOPE says whose run it was, where it ran
 * and on what code; what it observed (coverage, time, values, capabilities) attaches to spans of that code and joins the
 * envelope by its run id. Everything lives in git under `.silo/`, so it travels with the repo (the whole layout, and
 * who writes what: ./layout):
 *
 *   .silo/local/raw/<user>.jsonl                 one envelope per run, appended (a run kept local goes in
 *                                                local/runs/<user>.jsonl instead: RunScope)
 *   .silo/local/evidence/<user>/<env>/<file>.jsonl
 *                                                what that user's runs in that environment observed of <file>: one
 *                                                line per (span, kind), sorted, summaries that fade as runs go by
 *   .silo/runs/<user>.jsonl, .silo/evidence/     what a commit shares of both (./reduce)
 *   .silo/.gitattributes                         `*.jsonl merge=union`: a branch merge keeps both sides' lines,
 *                                                and the reader folds a span's duplicates
 *   .silo/local/                                 what stays on this machine (raw CPU profiles, full per-run detail):
 *                                                `.silo/.gitignore` keeps it out of git; everything else goes in
 *
 * No fs, no vscode, no node: whatever runs the program (the editor, a CLI, CI) gathers the facts and writes the lines
 * through its own file system; this decides their shape and where they go.
 */

import type { WsConsumer } from "./detect.js";
import { isEntry } from "@brianjenkins94/util/env";
import { digest } from "./graph.js";
import { evidencePathFor, localEvidencePathFor, reachersPathFor, readable, slug, VERSIONS } from "./layout.js";

/** Where a run ran — a coarse class detected automatically, plus a name its user chose (never a fingerprint). */
export interface Environment {
	/** What ran the code: tsval's interpreter, the almostnode runtime, the browser (a preview), or a Node process (a
	 *  command line, an MCP server's tool). */
	"runtime": "tsval" | "almostnode" | "preview" | "node";
	/** The engine under it, major version only: `chromium-140`, `firefox-131`, `node-24`. */
	"engine": string;
	/** The OS family: `macos`, `windows`, `linux`, `android`, `ios`, or `unknown`. */
	"os": string;
	/** Logical cores, and memory in GB where the platform says (it rounds: 0.25 to 8). */
	"cores": number;
	"memoryGb"?: number;
	/** The machine's name, as its user set it; `default` until they do. */
	"name": string;
}

/** A test a run ran, and how it came out. `id` is its file (repo-relative) and its titles, outermost first:
 *  `<file>#<title> › <title>` (`testId`), so a test is told apart by where it is before its name. */
export interface RanTest { "id": string; "outcome": "pass" | "fail" | "skip" | "todo"; "ms"?: number }

/** A test's id: its file, repo-relative, then its titles, outermost first. */
export const testId = (file: string, titles: readonly string[]): string => `${file}#${titles.join(" › ")}`;

/** One run, as `.silo/runs/<user>.jsonl` keeps it. */
export interface RunEnvelope {
	"type": "run";
	/** Its shape's (./layout `VERSIONS`): none, from before there was one, is the first. */
	"version"?: number;
	/** The run's id: what its observations carry to join it. A UUID — records outlive the session that made them. */
	"id": string;
	/** What was run, as typed (`node app.ts`, `npm run dev`), and the file or folder it ran (repo-relative) — or, for
	 *  something run that isn't a file, its kind and name (`tool:<name>`, an MCP server's tool). */
	"title": string;
	"entry": string;
	"cwd": string;
	/** ISO timestamps. */
	"startedAt": string;
	"endedAt": string;
	"exit": number;
	/** Stopped by its user (Ctrl-C, Stop) rather than ending by itself. */
	"stopped"?: true;
	/** Who ran it (a slug of their git identity: userSlug). */
	"user": string;
	"environment": Environment;
	/** The commit checked out when it ran, if any, and the blob oid of each file it ran (repo-relative path → git blob
	 *  oid) — exact for uncommitted code, and the version its observations describe. A named entry (`tool:<name>`) is
	 *  listed by its own version: a hash of its content. */
	"commit"?: string;
	"files": Record<string, string>;
	/** Every version of a file the run ran, when it ran more than one (a preview's hot updates): oids, oldest first. */
	"versions"?: Record<string, string[]>;
	/** What it did to the world — and what it didn't: each gated call (a capability, the resource it reached) once per
	 *  way it went, with how many calls went that way. Absent when it made no gated call. */
	"effects"?: Effect[];
	/** The packages whose code it ran, by `name@version` (a package with no version: its name), each with its integrity
	 *  when the lockfile names the install — so whether anyone ran a version later found compromised is a question these
	 *  records answer. Absent when it ran no package's code. */
	"packages"?: Record<string, RanPackage>;
	/** Files it ran whose code couldn't be parsed where it ran, so what ran there isn't kept (no evidence): repo-relative
	 *  path → why. Absent when everything it ran was kept. */
	"unparsed"?: Record<string, string>;
	/** A test run's tests (a file run by node:test, in the editor or out), each as it came out: what a test's history is
	 *  read from (./outcomes `runStandings`). Absent for a run that isn't one; empty for one that ran no test (its file
	 *  didn't load, say: `exit` says it failed). */
	"tests"?: RanTest[];
}

/** A package a run ran: its lockfile integrity (`sha512-…`), when the lockfile has the install. */
export interface RanPackage { "integrity"?: string }

/** A package whose code a run ran, as a runtime tells it: its name, its version, and its folder relative to the
 *  repository (`node_modules/a/node_modules/b`: how package-lock.json names an install). */
export interface LoadedPackage { "name": string; "version"?: string; "dir": string }

/** The packages a run ran, as its envelope keeps them: each by `name@version`, with the integrity a package-lock.json
 *  (lockfileVersion 2 or 3, its text) gives its install. Pure. */
export function ranPackages(loaded: LoadedPackage[], packageLock?: string): Record<string, RanPackage> {
	let installs: Record<string, { "version"?: string; "integrity"?: string }> = {};

	try {
		installs = (JSON.parse(packageLock ?? "{}") as { "packages"?: typeof installs }).packages ?? {};
	} catch {
		// an unreadable lockfile: the versions alone
	}

	const ran: Record<string, RanPackage> = {};

	for (const { name, version, dir } of loaded.toSorted((left, right) => left.dir.localeCompare(right.dir))) {
		const install = installs[dir];
		const integrity = install?.version === version
			? install?.integrity
			: undefined;

		ran[version === undefined
			? name
			: `${name}@${version}`] = integrity === undefined
			? {}
			: { "integrity": integrity };
	}

	return ran;
}

/** One kind of gated call a run made, and how it went: `made` for real; `denied` (it failed, as a refused call does);
 *  `skipped` (not made — the program went on as if it had done nothing); `given` (a rule's result in its place, or a
 *  recorded one). */
export interface Effect {
	"capability": string;
	"resource": string;
	"how": "made" | "denied" | "skipped" | "given";
	"calls": number;
	/** The package whose code made the call, by `name@version` (one of the run's `packages`); absent for the program's own. */
	"package"?: string;
	/** How it was decided: within what the package's baseline accepts of it (`baseline`); by the policy — a rule, or its
	 *  default — (`policy`); or, asked at the call, the person's answer: allowed this once (`once`), allowed always
	 *  (`always`: a rule in their policy now, too), or refused (`refused`). The answers are the policy's exceptions —
	 *  here, so they're on record whether or not the policy that grew from them is committed. Or, in a run nobody was
	 *  watching, what the call returned when it last ran for real, given back (`recorded`), or a file it wrote into its
	 *  own layer, thrown away when it ends (`layer`). Absent when nothing decided it (a call that wasn't gated). */
	"decided"?: "baseline" | "policy" | "once" | "always" | "refused" | "recorded" | "layer";
}

/** The user a git config names, as a slug: its `[user]` section's email local part, else its name. GitHub's noreply
 *  address (`<id>+<login>@users.noreply.github.com`, what the editor records for whoever signed in) names its login, so
 *  one person is one slug in the editor, in a terminal and in CI (`GITHUB_REPOSITORY_OWNER`). */
export function userSlug(gitConfig: string): string | undefined {
	let inUser = false;
	let email: string | undefined;
	let name: string | undefined;

	for (const raw of gitConfig.split(/\r?\n/u)) {
		const line = raw.trim();

		if (line.startsWith("[")) {
			inUser = /^\[user[\s\]"]/u.test(line); // `[user]` or `[user "x"]`, not `[remote …]`
		} else {
			const eq = line.indexOf("=");

			if (inUser && eq !== -1) {
				const key = line.slice(0, eq).trim().toLowerCase();
				const value = line.slice(eq + 1).trim();

				if (key === "email") {
					email = value;
				} else if (key === "name") {
					name = value;
				}
			}
		}
	}

	const noreply = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/u.exec(email ?? "");
	const local = email === undefined
		? name
		: email.split("@")[0];
	const source = noreply === null
		? local
		: noreply[1];

	return source === undefined
		? undefined
		: slug(source);
}

/** An environment's key — its name and class — for partitioning what it observed: `laptop.tsval.chromium-140.macos`.
 *  Cores and memory are left out: they don't change what a run observes, only how fast. */
export function environmentKey(environment: Environment): string {
	return [
		environment.name,
		environment.runtime,
		environment.engine,
		environment.os
	].map((part) => slug(part) ?? "unknown").join(".");
}

/** An envelope as one line of `.silo/runs/<user>.jsonl`, with its version. */
export function envelopeLine(envelope: RunEnvelope): string {
	return JSON.stringify({ "type": envelope.type, "version": VERSIONS.runs, ...envelope }) + "\n";
}

// Runs as they're shared, a line each, after the versions of the files they ran, each once: a run names them by id. An id
// comes from what it names, so two branches' lines merge.
export function storedRuns(runs: RunEnvelope[]): string {
	const versions = new Map<string, { "file": string; "oid": string }>();
	const lines = runs.map(function({ type, version, files, ...rest }) {
		const ran = Object.entries(files).map(function([file, oid]) {
			const id = digest(`${file}#${oid}`).slice(0, 8);

			versions.set(id, { "file": file, "oid": oid });

			return id;
		});

		return JSON.stringify({
			"type": type,
			"version": VERSIONS.storedRuns,
			...rest,
			"files": ran
		}) + "\n";
	});

	return [
		...[...versions].toSorted(([one], [other]) => one.localeCompare(other)).map(([id, { file, oid }]) => JSON.stringify({
			"type": "file",
			"id": id,
			"file": file,
			"oid": oid
		}) + "\n"),
		...lines
	].join("");
}

/** The envelopes in a runs file, as they ended (envelopeLine) or as they're shared (storedRuns) — a line that isn't one
 *  (a merge's leftovers, a hand edit), or of another version, is skipped — each run once (a branch merge can bring the
 *  same line in from both sides). */
export function parseRuns(text: string): RunEnvelope[] {
	const runs = new Map<string, RunEnvelope>();
	const versions = new Map<string, [string, string]>();

	for (const line of text.split("\n")) {
		try {
			const value = JSON.parse(line) as { "type"?: string; "id"?: string; "version"?: number; "file"?: string; "oid"?: string };

			if (value.type === "run" && typeof value.id === "string" && (value.version === VERSIONS.storedRuns || readable(value, VERSIONS.runs))) {
				runs.set(value.id, value as RunEnvelope);
			} else if (value.type === "file") {
				versions.set(value.id, [value.file, value.oid]);
			}
		} catch { /* not a line of ours */ }
	}

	// (after the whole file, as a merge can leave a version's line below a run that names it)
	return Array.from(runs.values(), (run) => (run.version === VERSIONS.storedRuns
		? {
				...run,
				"version": VERSIONS.runs,
				"files": Object.fromEntries((run.files as unknown as string[]).flatMap((id) => (versions.has(id)
					? [
							versions.get(id)
						]
					: [])))
			}
		: run));
}

/** What to ask the run ledger: runs that ran `file` (their entry, or any file they ran), by `user`, ended `since` (ISO);
 *  and of their effects, those whose capability is `capability` (`fs` matches `fs:read` and `fs:write`), whose resource
 *  contains `resource`, that went `how` — given any of these three, only the runs with such an effect. */
export interface RunQuery {
	"file"?: string;
	"user"?: string;
	"since"?: string;
	"capability"?: string;
	"resource"?: string;
	"how"?: Effect["how"];
	/** Runs that ran a package: `name` (any version) or `name@version`. */
	"package"?: string;
	/** Runs answered, newest first, at most (default 20); the effects rollup is over every run that matched. */
	"limit"?: number;
}

/** The ledger's answer: how many runs matched, the newest of them, and their effects added up — each kind of call with
 *  its calls across those runs, how many runs made it, and the first and last time (the runs' ends). */
export interface RunAnswer {
	"total": number;
	"runs": RunEnvelope[];
	"effects": (Effect & { "runs": number; "first": string; "last": string })[];
}

/** Ask runs (parseRuns') a RunQuery. */
export function queryRuns(runs: RunEnvelope[], query: RunQuery = {}): RunAnswer {
	const byEffect = query.capability !== undefined || query.resource !== undefined || query.how !== undefined;
	const wanted = (effect: Effect): boolean => (query.capability === undefined || effect.capability === query.capability || effect.capability.startsWith(query.capability + ":"))
		&& (query.resource === undefined || effect.resource.includes(query.resource))
		&& (query.how === undefined || effect.how === query.how);
	const matched = runs.filter((run) => (query.file === undefined || run.entry === query.file || query.file in run.files)
		&& (query.user === undefined || run.user === query.user)
		&& (query.since === undefined || run.endedAt >= query.since)
		&& (query.package === undefined || Object.keys(run.packages ?? {}).some((ran) => ran === query.package || ran.slice(0, ran.lastIndexOf("@") > 0
			? ran.lastIndexOf("@")
			: undefined) === query.package))
		&& (!byEffect || (run.effects ?? []).some(wanted))).toSorted((left, right) => right.endedAt.localeCompare(left.endedAt));
	const effects = new Map<string, RunAnswer["effects"][number]>();

	// (newest first, so the first a kind is seen in is its last)
	for (const run of matched) {
		for (const effect of (run.effects ?? []).filter(wanted)) {
			const key = `${effect.how}\0${effect.capability}\0${effect.resource}\0${effect.package ?? ""}\0${effect.decided ?? ""}`;
			const known = effects.get(key);

			if (known === undefined) {
				effects.set(key, {
					...effect,
					"runs": 1,
					"first": run.endedAt,
					"last": run.endedAt
				});
			} else {
				known.calls += effect.calls;
				known.runs += 1;
				known.first = run.endedAt;
			}
		}
	}

	return {
		"total": matched.length,
		"runs": matched.slice(0, query.limit ?? 20),
		"effects": [
			...effects.values()
		].toSorted((left, right) => right.runs - left.runs || left.capability.localeCompare(right.capability) || left.resource.localeCompare(right.resource))
	};
}

/** What a baseline says of each package (audit's `Baseline.packages`): its version, and what its own code can do — with,
 *  for each capability a later version gained, the version that gained it (`grew`). A fact, as the rest is: what a grown
 *  capability does at the call is the policy's to say (it asks, by default), never the baseline's. */
export type BaselinePackages = Record<string, { "version"?: string; "caps": string[]; "grew"?: Record<string, string> }>;

/** A package as it's installed: its version, and what its own code can do (`./detect`, by static analysis). */
export type InstalledPackages = Record<string, { "version"?: string; "caps": string[] }>;

/** A capability as a baseline names it: the network's kinds are `net`'s. */
function capabilityClass(capability: string): string {
	return capability.startsWith("net")
		? "net"
		: capability;
}

/** Whether `caps` (a baseline's, for one package) account for `capability`: by its class (`net.ws` is `net`'s), a coarse
 *  `fs` covering `fs:read` and `fs:write`. */
export function covers(caps: readonly string[], capability: string): boolean {
	const named = capabilityClass(capability);

	return caps.includes(named) || (named.startsWith("fs:") && caps.includes("fs"));
}

/** What a package's baseline accounts for at the call: what its code could do when it was added — not what a later
 *  version grew, which is outside the baseline until the policy allows it. */
export function settledCaps(entry: BaselinePackages[string]): string[] {
	return entry.caps.filter((capability) => entry.grew?.[capability] === undefined);
}

/**
 * What the gate decides a package's call against: the settled join — what the part of `name` the project's code uses
 * could reach when it began to (each workspace's entries for it, its subpaths too, less what grew since) — or, for a
 * package no workspace imports itself (one a dependency uses), the whole package's settled capabilities. Undefined when
 * the baseline has neither.
 */
export function settledReach(baseline: { "consumer"?: Record<string, WsConsumer>; "packages"?: BaselinePackages }, name: string): string[] | undefined {
	const entries = Object.values(baseline.consumer ?? {}).flatMap((workspace) => Object.entries(workspace).filter(([spec, entry]) => entry.kind === "package" && (spec === name || spec.startsWith(name + "/"))).map(([, entry]) => entry));

	if (entries.length > 0) {
		return [
			...new Set(entries.flatMap((entry) => entry.caps.filter((capability) => entry.grew?.[capability] === undefined)))
		].sort();
	}

	const entry = baseline.packages?.[name];

	return entry === undefined
		? undefined
		: settledCaps(entry);
}

/**
 * The baseline's `consumer` brought up to the code's use of its dependencies now (`next`): each entry as it is now, and
 * what its reach gained since `previous` — a capability the entry couldn't reach before — recorded in its `grew` with
 * what brought it in: the members the code started using, else the version the package moved to. A use that's new
 * altogether grows too (the code started using a package it had), unless the package itself is new (`added`: taken as
 * it is, as syncPackages takes a library added). With no `previous` (the baseline being made) nothing grows. Pure;
 * `grew` names the entries that grew, `workspace spec`.
 *
 * `seen`: the code's use now from the files `previous` was read from alone, when `next` was read from more (the editor
 * reads what TypeScript's server holds, which grows as its projects load, so a file can be read for the first time long
 * after the baseline was made): only that can have grown, and what the rest brings is taken as it is. Left out, it's
 * `next`: every file was read both times, as the command line reads them.
 */
// eslint-disable-next-line complexity -- One pass over each entry, weighing what grew, and its cases of `before` read best together.
export function syncConsumer(previous: Record<string, WsConsumer> | undefined, next: Record<string, WsConsumer>, added: ReadonlySet<string> = new Set(), seen: Record<string, WsConsumer> = next): { "consumer": Record<string, WsConsumer>; "grew": string[] } {
	const consumer: Record<string, WsConsumer> = structuredClone(next);
	const grew: string[] = [];

	if (previous === undefined) {
		return { "consumer": consumer, "grew": grew };
	}

	for (const [workspace, entries] of Object.entries(consumer)) {
		for (const [spec, entry] of Object.entries(entries)) {
			const before = previous[workspace]?.[spec];
			const name = spec.startsWith("@")
				? spec.split("/").slice(0, 2).join("/")
				: spec.split("/")[0];
			const kept = { ...before?.grew };
			// (the use from files read before: what changed in it is what can have grown)
			const counted = seen[workspace]?.[spec];

			if (counted !== undefined && (before !== undefined || (entry.kind === "package" && !added.has(name)))) {
				const members = counted.members.filter((member) => before?.members.includes(member) !== true);
				const opened = counted.dynamic && before?.dynamic !== true;
				const moved = before !== undefined && before.version !== entry.version;

				// (the same members, the same version, as dynamic as it was: what it reaches now that it didn't, files read
				// for the first time brought in)
				if (before === undefined || members.length > 0 || opened || moved) {
					const reach = before?.caps ?? [];
					let origin = entry.version ?? "";

					if (members.length > 0) {
						origin = members.join(", ");
					} else if (opened) {
						origin = "*";
					}

					for (const capability of entry.caps.filter((each) => !covers(reach, each))) {
						kept[capability] ??= origin;
					}
				}
			}

			// (what grew stays grown while it's still reached; a capability no longer reached drops out)
			const still = Object.fromEntries(Object.entries(kept).filter(([capability]) => entry.caps.includes(capability)));

			if (Object.keys(still).length > 0) {
				entry.grew = still;
			}

			if (Object.keys(still).length > Object.keys(before?.grew ?? {}).filter((capability) => entry.caps.includes(capability)).length) {
				grew.push(workspace + " " + spec);
			}
		}
	}

	return { "consumer": consumer, "grew": grew };
}

/** baseline.json's `join` mark: 1 when the consumer's package entries hold their joins (what the code's use of each can
 *  reach). A baseline without it — from before, or written by a front end that doesn't slice — has none to keep or to
 *  grow from. */
export const JOIN = 1;

/** One slice of a package to read for the join: the workspace and specifier of the code's use, and the members it uses
 *  (`*`: all of them — a dynamic use, or one that names none). */
export interface JoinSlice { "workspace": string; "spec": string; "members": string[] }

/** The package a specifier names (`@scope/name/sub` → `@scope/name`). */
function packageOfSpec(spec: string): string {
	return spec.split("/").slice(0, spec.startsWith("@")
		? 2
		: 1).join("/");
}

/**
 * The slices to read for the code's use now (`next`, consumerOf's), by package: every package entry's, but one that's
 * the same use of the same version as in `existing` (a baseline with the join mark), whose join is kept — set on `next`,
 * which this changes. Both front ends read what this names (the editor off tarballs, the command line off node_modules)
 * and set each entry's `caps` to its slice's, or the whole package's where no slice could be built.
 */
export function joinsWanted(next: Record<string, WsConsumer>, existing: { "consumer"?: Record<string, WsConsumer>; "join"?: number } | undefined): Map<string, JoinSlice[]> {
	const slices = new Map<string, JoinSlice[]>();

	for (const [workspace, entries] of Object.entries(next)) {
		for (const [spec, entry] of Object.entries(entries).filter(([, each]) => each.kind === "package")) {
			const before = existing?.join === JOIN
				? existing.consumer?.[workspace]?.[spec]
				: undefined;

			// eslint-disable-next-line ts/prefer-optional-chain -- An entry with no version would match a missing `before` that way.
			if (before !== undefined && before.version === entry.version && before.dynamic === entry.dynamic && before.members.join() === entry.members.join()) {
				entry.caps = before.caps;
			} else {
				const name = packageOfSpec(spec);

				slices.set(name, [
					...slices.get(name) ?? [],
					{
						"workspace": workspace,
						"spec": spec,
						"members": entry.dynamic || entry.members.length === 0
							? ["*"]
							: entry.members
					}
				]);
			}
		}
	}

	return slices;
}

/** What the code's use grows from (syncConsumer's `previous`): `existing`'s consumer when it holds joins and was read —
 *  an empty one wasn't (the code couldn't be read when the baseline was made) — else undefined: nothing grows. */
export function joinedBefore(existing: { "consumer"?: Record<string, WsConsumer>; "join"?: number } | undefined): Record<string, WsConsumer> | undefined {
	return existing?.join === JOIN && Object.keys(existing.consumer ?? {}).length > 0
		? existing.consumer
		: undefined;
}

/**
 * `baseline` brought up to what's `installed` — what changes when libraries are added, never what runs see. A package
 * not in it is taken as its code is now (trust on first use: what a library can do is settled when it's added). A new
 * version takes the old one's place; what it can do that the old couldn't is recorded with the version that grew it,
 * and asks at the call as anything outside the baseline does. A package no longer installed stays: what it could do
 * still was. Pure; `changed` names the packages, by what happened to each (`grew`: a new version that can do more).
 */
export function syncPackages(baseline: BaselinePackages, installed: InstalledPackages): { "packages": BaselinePackages; "changed": { "added": string[]; "updated": string[]; "grew": string[] } } {
	const packages: BaselinePackages = structuredClone(baseline);
	const changed = { "added": [] as string[], "updated": [] as string[], "grew": [] as string[] };

	for (const [name, now] of Object.entries(installed).toSorted(([one], [other]) => one.localeCompare(other))) {
		const entry = packages[name];
		const caps = now.caps.toSorted();

		if (entry === undefined) {
			packages[name] = {
				...now.version === undefined
					? {}
					: { "version": now.version },
				"caps": caps
			};
			changed.added.push(name);
		} else if (entry.version !== now.version) {
			const grown = caps.filter((capability) => !covers(entry.caps, capability));
			const grew = {
				...entry.grew,
				...Object.fromEntries(grown.map((capability) => [capability, now.version ?? ""]))
			};

			packages[name] = {
				...now.version === undefined
					? {}
					: { "version": now.version },
				"caps": [
					...entry.caps,
					...grown
				].toSorted(),
				...Object.keys(grew).length === 0
					? {}
					: { "grew": grew }
			};
			(grown.length === 0
				? changed.updated
				: changed.grew).push(name);
		}
	}

	return { "packages": packages, "changed": changed };
}

/** A package's call a run made that its baseline doesn't account for: the package isn't in it (`new`), or the
 *  capability isn't among what it could do when added (`beyond`; `grew`: the version that gained it, when one did) —
 *  with the run it was in, and the baseline's version, when the one that ran isn't it. A refused or skipped call counts
 *  too: it's what the package tried. */
export interface BeyondBaseline {
	"kind": "new" | "beyond";
	"package": string;
	"capability": string;
	"resource": string;
	"how": Effect["how"];
	"calls": number;
	"run": { "id": string; "user": string; "entry": string; "endedAt": string };
	"grew"?: string;
	"baseline"?: BaselinePackages[string];
}

/** Every package call in `runs` that `baseline` (the baseline's packages) doesn't account for, newest run first. Pure:
 *  the runs and the baseline are both committed, so this is as true of the history as of now. */
export function beyondBaseline(runs: RunEnvelope[], baseline: BaselinePackages): BeyondBaseline[] {
	const found: BeyondBaseline[] = [];

	for (const run of runs.toSorted((one, other) => other.endedAt.localeCompare(one.endedAt))) {
		for (const effect of run.effects ?? []) {
			if (effect.package !== undefined) {
				const at = effect.package.lastIndexOf("@");
				const name = at > 0
					? effect.package.slice(0, at)
					: effect.package;
				const version = at > 0
					? effect.package.slice(at + 1)
					: undefined;
				const entry = baseline[name];
				const covered = entry !== undefined && covers(settledCaps(entry), effect.capability);
				const grew = Object.entries(entry?.grew ?? {}).find(([capability]) => covers([capability], effect.capability))?.[1];

				if (!covered) {
					found.push({
						"kind": entry === undefined
							? "new"
							: "beyond",
						"package": effect.package,
						"capability": effect.capability,
						"resource": effect.resource,
						"how": effect.how,
						"calls": effect.calls,
						"run": {
							"id": run.id,
							"user": run.user,
							"entry": run.entry,
							"endedAt": run.endedAt
						},
						...grew === undefined
							? {}
							: { "grew": grew },
						...entry === undefined || entry.version === version
							? {}
							: { "baseline": entry }
					});
				}
			}
		}
	}

	return found;
}

/** How far to trust what an entry does, from its runs (`confidence`). */
export interface Confidence {
	/** `unproven` (score under 20), `provisional` (under 60), or `trusted`. */
	"band": "unproven" | "provisional" | "trusted";
	/** The lower bound, as a percentage. */
	"score": number;
	/** How many runs it has. */
	"n": number;
}

/** A run of an earlier version of an entry counts this much of a run. */
const EARLIER_VERSION = 0.4;

/**
 * How far to trust what `entry` does — a file, or a named unit (`tool:<name>`) — from its runs: a 95% Wilson lower bound
 * on the share of them that ended cleanly (exit 0). A run of the version it is now (`files[entry]` is `version`) counts
 * as a whole run, one of an earlier version as 0.4 of one, so trust rises with clean runs and fades when the code
 * changes. A run its user stopped says nothing either way and doesn't count. Whose runs count is the caller's: everyone's
 * shared runs make it the team's confidence, one user's runs make it theirs.
 */
export function confidence(runs: RunEnvelope[], entry: string, version: string): Confidence {
	const own = runs.filter((run) => run.entry === entry && run.stopped !== true);
	let total = 0;
	let clean = 0;

	for (const run of own) {
		const weight = run.files[entry] === version
			? 1
			: EARLIER_VERSION;

		total += weight;

		if (run.exit === 0) {
			clean += weight;
		}
	}

	if (total === 0) {
		return { "band": "unproven", "score": 0, "n": 0 };
	}

	const share = clean / total;
	const z = 1.96;
	const bound = (share + z * z / (2 * total) - z * Math.sqrt((share * (1 - share) + z * z / (4 * total)) / total)) / (1 + z * z / total);

	let band: Confidence["band"] = "trusted";

	if (bound < 0.2) {
		band = "unproven";
	} else if (bound < 0.6) {
		band = "provisional";
	}

	return {
		"band": band,
		"score": Math.round(bound * 100),
		"n": own.length
	};
}

/** What runs observed at one span of one file. Spans are BABLR `spanAnchors` ids — content-addressed, so a span keeps
 *  its id when code around it moves or changes, and gets a new one when it's edited itself (its evidence stays behind
 *  and fades). `key` names the scheme that made the id, so a change of scheme is explicit. Each kind keeps two sorts of
 *  number: faded ones (`w`, `runs`), which say how strong and how recent the evidence is, and strict ones, counted since
 *  the span last changed and never faded (a quick fix needs a strict claim, not a weighted guess). */
interface Observed {
	"span": string;
	"key": "bablr1";
	/** The faded total behind the kind's evidence (how often it ran, values seen, arms taken): each run of its file
	 *  multiplies it by 2^(−1/halfLife) and adds that run's. */
	"w": number;
	/** How many runs reported it, faded the same way — the evidence behind `w`. */
	"runs": number;
	/** How many runs observed it since its span last changed (strict): for `reached`, the runs it ran in. */
	"ever": number;
	/** The last run that reported it, and when. */
	"lastRun": string;
	"lastAt": string;
}

/** Whether, and how often, a statement ran. */
/** Whether a statement ran: `ever` is the runs it ran in, `tried` the runs that reported it, ran or not (a strict count:
 *  `runs` fades, and tops out near 29 at a half-life of 20, so a statement that never ran couldn't rest on more). */
// `by` is the keys (reachKey) of the tests and ways in whose latest run in this environment reached the statement.
// `version` is the blob id of the file as the last run that reported it counted it, and `at` where the statement was in
// it (./carry's placer): a reader carries it to the file as it is now by a line diff, where its id alone tells it from
// the same code elsewhere in the file only by what's before it (D-10).
export interface ReachedObservation extends Observed { "kind": "reached"; "tried"?: number; "by"?: string[]; "version"?: string; "at"?: string }

// Where a span was, in the version of its file a run counted (ReachedObservation).
export interface Placed { "version": string; "at": string }

/** What went through a value site (`a?.b`'s `a`, `a ?? b`'s `a`, a parameter, a return): strict counts of values seen,
 *  of nullish ones, and of each type tag (RUNTIME-EVIDENCE.md, the second slice). */
export interface ValueObservation extends Observed {
	"kind": "value";
	"seen": number;
	"nullish": number;
	"tags": Record<string, number>;
}

/** Which way a branch went (an `if`, a conditional, `&&`, `||`): a strict count of each arm taken. */
export interface BranchObservation extends Observed {
	"kind": "branch";
	"arms": number[];
}

/** What made a function's calls impure, as a run counts them (tsval's `escapes`): wrote outside it, made an effect, read
 *  the clock or random numbers — and calls into code the run can't see into (`unwatched`: a package's), which could have
 *  been any of them. */
export interface PurityCounts { "write": number; "effect": number; "nondeterministic": number; "unwatched": number }

/** How a function's calls went (silo README, *Purity*): strict counts of its calls, and of those impure each way, since
 *  its span last changed; the first impurity seen (what, and of which kind); and the first code it called that runs
 *  can't see into. The faded weight is its calls. A function judged unknown and run often, never impure and never
 *  unwatched, is "seen 4,000 times, never impure"; one judged pure and seen impure, an assumption broken. */
export interface PurityObservation extends Observed, PurityCounts {
	"kind": "purity";
	"calls": number;
	"first"?: { "kind": "write" | "effect" | "nondeterministic"; "what": string };
	"unseen"?: string;
}

/** Where a function's time went in the runs that profiled it (a preview's CPU profile): its own time, the faded weight
 *  (`w`, ms); its time with what it called (`totalMs`) and how long those profiles sampled (`profiledMs`), faded the same
 *  way, so `w / profiledMs` is its share of the time; and who called it and what it called, by name, each by its ms. */
export interface TimeObservation extends Observed {
	"kind": "time";
	"totalMs": number;
	"profiledMs": number;
	"callers": Record<string, number>;
	"callees": Record<string, number>;
}

export type Observation = ReachedObservation | ValueObservation | BranchObservation | PurityObservation | TimeObservation;

/** The kinds an evidence file holds. */
const KINDS = new Set<string>([
	"reached",
	"value",
	"branch",
	"purity",
	"time"
]);

/** At most this many type tags a value observation keeps; the rest count as `other`. */
export const MAX_TAGS = 8;

/** How many runs of a file halve the weight of what earlier runs observed in it (RUNTIME-EVIDENCE.md, D2). */
export const HALF_LIFE_RUNS = 20;

/** Below this many faded runs, a span no run reports any more (its code changed or went) is dropped. */
const FORGOTTEN = 0.05;

/** Where `user`'s runs in `environment` keep what they observed of `file` (repo-relative), from the repo root:
 *  committed, what was seen (`stableOf`). */
export function evidencePath(user: string, environment: Environment, file: string): string {
	return evidencePathFor(user, environmentKey(environment), file);
}

/** The same on this machine (`.silo/local/`): every count, weight and run behind it (`Observation`). */
export function localEvidencePath(user: string, environment: Environment, file: string): string {
	return localEvidencePathFor(user, environmentKey(environment), file);
}

/** The observations in an evidence file — junk skipped, and a span's duplicate lines (a branch merge brings both
 *  sides') folded to the one last reported. */
export function parseEvidence(text: string): Observation[] {
	const bySpan = new Map<string, Observation>();

	for (const line of text.split("\n")) {
		try {
			const value = JSON.parse(line) as Partial<Observation>;

			if (typeof value.span === "string" && KINDS.has(value.kind) && typeof value.lastAt === "string") {
				const id = value.kind + " " + value.span;
				const known = bySpan.get(id);

				if (known === undefined || value.lastAt > known.lastAt) {
					bySpan.set(id, value as Observation);
				}
			}
		} catch { /* not a line of ours */ }
	}

	return [
		...bySpan.values()
	];
}

/** An evidence file's text: one observation per line, sorted by kind and span so concurrent edits touch distinct lines.
 *  Given the file's text before (`kept`), its lines of a kind this silo doesn't know stay, sorted in with the rest. */
export function evidenceText(observations: Observation[], kept = ""): string {
	const unknown = kept.split("\n").flatMap((line) => {
		try {
			const value = JSON.parse(line) as { "kind"?: unknown; "span"?: unknown };

			return typeof value.span === "string" && typeof value.kind === "string" && !KINDS.has(value.kind)
				? [
						{ "order": value.kind + " " + value.span, "line": line }
					]
				: [];
		} catch {
			return [];
		}
	});
	const known = observations.map((observation) => ({
		"order": observation.kind + " " + observation.span,
		"line": JSON.stringify(observation)
	}));

	return [
		...known,
		...unknown
	].sort((left, right) => left.order.localeCompare(right.order)).map(({ line }) => line + "\n").join("");
}

/**
 * Fold one run's reports of one kind into what earlier runs observed of a file: every span the run reports fades and
 * adds this run (`add`); a span of that kind it no longer reports (its code changed, or went, or didn't run) only
 * fades, and is dropped once it's faded away. Observations of other kinds pass through as they were.
 */
function fold<Kind extends Observation, Report extends { "span": string }>(kind: Kind["kind"], known: Observation[], reports: Report[], run: { "id": string; "at": string }, halfLife: number, merge: (a: Report, b: Report) => Report, add: (before: Kind | undefined, report: Report, fade: number) => Omit<Kind, "span" | "key" | "kind" | "runs" | "lastRun" | "lastAt">): Observation[] {
	const fade = 2 ** (-1 / halfLife);
	const bySpan = new Map(known.filter((observation): observation is Kind => observation.kind === kind).map((observation) => [observation.span, observation]));
	const reported = new Map<string, Report>();

	// One span can stand for several reports (statements pickAnchor gave one span): they happened together, so they add up.
	for (const report of reports) {
		const before = reported.get(report.span);

		reported.set(report.span, before === undefined
			? report
			: merge(before, report));
	}

	const folded: Observation[] = known.filter((observation) => observation.kind !== kind);

	for (const [span, observation] of bySpan) {
		if (!reported.has(span)) {
			const runs = observation.runs * fade;

			// (one a test reached stays until that test's next run takes it off: reachedBy)
			if (runs >= FORGOTTEN || ((observation as ReachedObservation).by ?? []).length > 0) {
				folded.push({ ...observation, "w": observation.w * fade, "runs": runs });
			}
		}
	}

	for (const [span, report] of reported) {
		const before = bySpan.get(span);

		// eslint-disable-next-line ts/no-unnecessary-type-assertion -- tsc needs it, and the fix would remove it.
		folded.push({
			...before,
			"span": span,
			"key": "bablr1",
			"kind": kind,
			...add(before, report, fade),
			"runs": (before?.runs ?? 0) * fade + 1,
			"lastRun": run.id,
			"lastAt": run.at
		} as Kind);
	}

	return folded;
}

/** `a`'s and `b`'s tag counts summed. Past MAX_TAGS kinds, the most counted MAX_TAGS − 1 are kept and the rest count
 *  as `other`. */
function mergeTags(left: Record<string, number>, right: Record<string, number>): Record<string, number> {
	const sum: Record<string, number> = { ...left };

	for (const [tag, count] of Object.entries(right)) {
		sum[tag] = (sum[tag] ?? 0) + count;
	}

	if (Object.keys(sum).length <= MAX_TAGS) {
		return sum;
	}

	const ranked = Object.entries(sum).filter(([tag]) => tag !== "other").sort(([x, xCount], [y, yCount]) => yCount - xCount || x.localeCompare(y));
	const kept = ranked.slice(0, MAX_TAGS - 1);
	const other = (sum["other"] ?? 0) + ranked.slice(MAX_TAGS - 1).reduce((total, [, count]) => total + count, 0);

	return {
		...Object.fromEntries(kept),
		"other": other
	};
}

/**
 * One run's coverage of a file, folded in: every statement it reports (with how often it ran — 0 for one that didn't)
 * fades and adds this run; a statement it no longer reports only fades, and is dropped once it's faded away.
 */
export function foldReached(known: Observation[], reached: ({ "span": string; "count": number } & Partial<Placed>)[], run: { "id": string; "at": string }, halfLife = HALF_LIFE_RUNS): Observation[] {
	return fold<ReachedObservation, { "span": string; "count": number } & Partial<Placed>>("reached", known, reached, run, halfLife, (left, right) => ({ ...left, "count": left.count + right.count }), (before, { count, version, at }, fade) => ({
		...version === undefined || at === undefined
			? {}
			: { "version": version, "at": at },
		"w": (before?.w ?? 0) * fade + count,
		"ever": (before?.ever ?? 0) + (count > 0
			? 1
			: 0),
		"tried": (before?.tried ?? Math.max(before?.ever ?? 0, Math.round(before?.runs ?? 0))) + 1
	}));
}

// A test's or a way in's key on what it reached: short, since a statement can name a hundred.
export const reachKey = (file: string, name: string): string => digest(`${file}#${name}`).slice(0, 8);

// A test or way in whose latest run in an environment reached code there: when that run ended, and the files it reached,
// which its next run takes it off. Each environment lists them beside its folder (reachersPath).
export interface Reacher { "key": string; "file": string; "name": string; "at": string; "files": string[] }

// One run's tests and ways in, put on what they reached of a file: `replaced` (the run's, and any it replaces) come off
// every statement, and each goes back on the statements it reached now (`reached`, span to keys). Fold the run's
// coverage in first, so each of those has an observation.
export function reachedBy(known: Observation[], replaced: ReadonlySet<string>, reached: Record<string, string[]>): Observation[] {
	return known.map(function(observation) {
		if (observation.kind !== "reached") {
			return observation;
		}

		const { by, ...rest } = observation;
		const kept = (by ?? []).filter((key) => !replaced.has(key));
		const now = [
			...new Set(kept.concat(reached[observation.span] ?? []))
		].toSorted();

		return now.length > 0
			? { ...rest, "by": now }
			: rest;
	});
}

// Where a machine with no counts of its own starts a file from: its committed lines, so a fold there keeps which tests
// reached what. A statement's counts start at the runs it rests on; other kinds start over.
export function fromStable(stable: StableObservation[]): Observation[] {
	return stable.flatMap(function(line): Observation[] {
		if (line.kind !== "reached") {
			return [];
		}

		return [
			{
				"span": line.span,
				"key": line.key,
				"kind": "reached",
				"w": line.ran
					? line.runs
					: 0,
				"runs": line.runs,
				"ever": line.ran
					? line.runs
					: 0,
				"tried": line.runs,
				"lastRun": "",
				"lastAt": "",
				...line.by === undefined
					? {}
					: { "by": line.by },
				...line.version === undefined || line.at === undefined
					? {}
					: { "version": line.version, "at": line.at }
			}
		];
	});
}

export function reachersPath(user: string, environment: Environment): string {
	return reachersPathFor(user, environmentKey(environment));
}

// An environment's tests and ways in, a line each. A merge brings both sides' line for a test: its latest run's wins.
export function parseReachers(text: string): Reacher[] {
	const byKey = new Map<string, Reacher>();

	for (const line of text.split("\n")) {
		try {
			const value = JSON.parse(line) as Partial<Reacher>;

			if (typeof value.key === "string" && typeof value.at === "string" && Array.isArray(value.files) && (byKey.get(value.key)?.at ?? "") < value.at) {
				byKey.set(value.key, value as Reacher);
			}
		} catch { /* not a line of ours */ }
	}

	return Array.from(byKey.values());
}

export function reachersText(reachers: Reacher[]): string {
	return reachers.toSorted((one, other) => one.key.localeCompare(other.key)).map(function(reacher) {
		const line = {
			"key": reacher.key,
			"file": reacher.file,
			"name": reacher.name,
			"at": reacher.at,
			"files": reacher.files.toSorted()
		};

		return JSON.stringify(line) + "\n";
	}).join("");
}

/** One run's value sites of a file, folded in: what went through each site that ran adds to its strict counts, and its
 *  faded weight (values seen). A site that didn't run this time only fades. */
export function foldValues(known: Observation[], values: { "span": string; "seen": number; "nullish": number; "tags": Record<string, number> }[], run: { "id": string; "at": string }, halfLife = HALF_LIFE_RUNS): Observation[] {
	return fold<ValueObservation, { "span": string; "seen": number; "nullish": number; "tags": Record<string, number> }>("value", known, values, run, halfLife, (left, right) => ({
		"span": left.span,
		"seen": left.seen + right.seen,
		"nullish": left.nullish + right.nullish,
		"tags": mergeTags(left.tags, right.tags)
	}), (before, report, fade) => ({
		"w": (before?.w ?? 0) * fade + report.seen,
		"ever": (before?.ever ?? 0) + 1,
		"seen": (before?.seen ?? 0) + report.seen,
		"nullish": (before?.nullish ?? 0) + report.nullish,
		"tags": mergeTags(before?.tags ?? {}, report.tags)
	}));
}

/** One run's branches of a file, folded in: each arm taken adds to its strict count; the faded weight is the branch's
 *  times taken. A branch that didn't run this time only fades. */
export function foldBranches(known: Observation[], branches: { "span": string; "arms": number[] }[], run: { "id": string; "at": string }, halfLife = HALF_LIFE_RUNS): Observation[] {
	const addArms = (left: number[], right: number[]): number[] => Array.from({
		"length": Math.max(left.length, right.length)
	}, (_, arm) => (left[arm] ?? 0) + (right[arm] ?? 0));

	return fold<BranchObservation, { "span": string; "arms": number[] }>("branch", known, branches, run, halfLife, (left, right) => ({
		"span": left.span,
		"arms": addArms(left.arms, right.arms)
	}), (before, report, fade) => ({
		"w": (before?.w ?? 0) * fade + report.arms.reduce((total, count) => total + count, 0),
		"ever": (before?.ever ?? 0) + 1,
		"arms": addArms(before?.arms ?? [], report.arms)
	}));
}

/** What's committed of what was observed at a span (the user, 2026-11-26: "stable lines"): what was seen, not how
 *  often or when — so a run that behaves as the ones before it changes no committed line, and one that doesn't (an arm
 *  taken for the first time, a new type, a statement that stopped running) is the diff. The counts, weights and runs
 *  behind it stay on the machine (`localEvidencePath`). `runs` is how many runs it rests on, as the floor of RUN_FLOORS
 *  it has reached, so a quick fix's threshold can be held to someone else's evidence too. Time isn't committed: no two
 *  runs' are the same. */
export type StableObservation = { "span": string; "key": "bablr1"; "runs": number; "claim"?: Claim } & (
	| ({ "kind": "reached"; "ran": boolean; "by"?: string[] } & Partial<Placed>)
	| { "kind": "value"; "tags": string[]; "nullish": boolean }
	| { "kind": "branch"; "taken": number[] }
	| { "kind": "purity"; "impure": (keyof PurityCounts)[]; "first"?: PurityObservation["first"]; "unseen"?: string }
);

/** The runs a stable line can say it rests on: each the floor of a range, so the line changes only as one is crossed. */
export const RUN_FLOORS = [1, 3, 10, 30, 100];

const floorOf = (runs: number): number => RUN_FLOORS.findLast((floor) => runs >= floor) ?? 0;

/** What a committed line can claim (the user, 2026-11-26: "contribute local evidence when it becomes high confidence"):
 *  that a statement never ran, a value was never nullish, a branch only ever took one arm, a function was never impure
 *  — each since its code last changed. Someone else's editor acts on a claim (a quick fix) without the counts behind it,
 *  which stay on this machine; so a claim says the counts passed CLAIM_BAR, and a run that breaks it takes it away. */
export type Claim = "neverRan" | "neverNullish" | "onlyArm" | "pure";

/** What a claim rests on: runs, strictly counted, and tries in them (values seen, a branch's times, a function's calls;
 *  for a statement, its runs). Stricter than a quick fix on this machine's own counts (3 runs, 10 tries: the person
 *  sees them) because others act on a claim unseen: 100 tries never contradicted is at most 1 in 33 (95% sure). */
export const CLAIM_BAR = { "runs": 30, "tries": 100 };

/** The claim `observation`'s counts back, if any (`Claim`). */
export function claimOf(observation: Observation): Claim | undefined {
	const passes = (runs: number, tries: number): boolean => runs >= CLAIM_BAR.runs && tries >= CLAIM_BAR.tries;

	switch (observation.kind) {
		case "reached": {
			const tried = observation.tried ?? Math.max(observation.ever, Math.round(observation.runs));

			return observation.ever === 0 && tried >= CLAIM_BAR.runs
				? "neverRan"
				: undefined;
		}

		case "value":
			return observation.nullish === 0 && passes(observation.ever, observation.seen)
				? "neverNullish"
				: undefined;

		case "branch":
			return observation.arms.filter((count) => count > 0).length === 1 && passes(observation.ever, observation.arms.reduce((total, count) => total + count, 0))
				? "onlyArm"
				: undefined;

		case "purity":
			return observation.write + observation.effect + observation.nondeterministic + observation.unwatched === 0 && passes(observation.ever, observation.calls)
				? "pure"
				: undefined;

		case "time":
		default:
			return undefined;
	}
}

/** What's committed of `observations` (`StableObservation`), sorted as `evidenceText` sorts. */
export function stableOf(observations: Observation[]): StableObservation[] {
	return observations.flatMap((observation): StableObservation[] => {
		const claim = claimOf(observation);
		const base = {
			"span": observation.span,
			"key": observation.key,
			"runs": floorOf(Math.max(observation.ever, observation.kind === "reached"
				? observation.tried ?? 0
				: 0, Math.round(observation.runs))),
			...claim === undefined
				? {}
				: { "claim": claim }
		} as const;

		switch (observation.kind) {
			case "reached":
				return [
					{
						...base,
						"kind": "reached",
						"ran": observation.ever > 0,
						...observation.by === undefined
							? {}
							: { "by": observation.by },
						...observation.version === undefined || observation.at === undefined
							? {}
							: { "version": observation.version, "at": observation.at }
					}
				];

			case "value":
				return [
					{
						...base,
						"kind": "value",
						"tags": Object.keys(observation.tags).filter((tag) => (observation.tags[tag] ?? 0) > 0).sort(),
						"nullish": observation.nullish > 0
					}
				];

			case "branch":
				return [
					{
						...base,
						"kind": "branch",
						"taken": observation.arms.flatMap((count, arm) => (count > 0
							? [arm]
							: []))
					}
				];

			case "purity":
				return [
					{
						...base,
						"kind": "purity",
						"impure": ([
							"write",
							"effect",
							"nondeterministic",
							"unwatched"
						] as const).filter((kind) => observation[kind] > 0),
						...observation.first === undefined
							? {}
							: { "first": observation.first },
						...observation.unseen === undefined
							? {}
							: { "unseen": observation.unseen }
					}
				];

			case "time":
			default:
				return [];
		}
	});
}

const STABLE_KINDS = new Set<string>(["reached", "value", "branch", "purity"]);

/** The stable observations in a committed evidence file. A line that isn't one (an earlier silo's, with its counts and
 *  `lastAt`; junk) is skipped. */
export function parseStable(text: string): StableObservation[] {
	return text.split("\n").flatMap((line) => {
		try {
			const value = JSON.parse(line) as Partial<StableObservation> & { "lastAt"?: unknown };

			return typeof value.span === "string" && STABLE_KINDS.has(value.kind) && typeof value.runs === "number" && value.lastAt === undefined
				? [value as StableObservation]
				: [];
		} catch {
			return [];
		}
	});
}

/** The fields a stable line of this silo's writes: any other, on a line it rewrites, is kept. */
const STABLE_FIELDS = new Set([
	"span",
	"key",
	"runs",
	"claim",
	"kind",
	"ran",
	"by",
	"tags",
	"nullish",
	"taken",
	"impure",
	"first",
	"unseen"
]);

/** A committed evidence file's text: one stable line per span, sorted by kind and span. Given the file's text before
 *  (`kept`), what this silo doesn't know stays: a line of a kind it doesn't know, as `evidenceText` keeps one, and a
 *  field it doesn't write on a line it rewrites. Lines from before stable lines (with `lastAt`) go: they're the
 *  machine's now. */
export function stableText(stable: StableObservation[], kept = ""): string {
	const unknown: { "order": string; "line": string }[] = [];
	const extra = new Map<string, Record<string, unknown>>();

	for (const line of kept.split("\n")) {
		try {
			const value = JSON.parse(line) as Record<string, unknown>;

			if (typeof value["span"] === "string" && typeof value["kind"] === "string") {
				if (!KINDS.has(value["kind"])) {
					unknown.push({ "order": value["kind"] + " " + value["span"], "line": line });
				} else if (value["lastAt"] === undefined) {
					const fields = Object.fromEntries(Object.entries(value).filter(([field]) => !STABLE_FIELDS.has(field)));

					if (Object.keys(fields).length > 0) {
						extra.set(value["kind"] + " " + value["span"], fields);
					}
				}
			}
		} catch { /* not a line of ours */ }
	}

	return [
		...stable.map((each) => ({
			"order": each.kind + " " + each.span,
			"line": JSON.stringify({
				...each,
				...extra.get(each.kind + " " + each.span)
			})
		})),
		...unknown
	].sort((left, right) => left.order.localeCompare(right.order)).map(({ line }) => line + "\n").join("");
}

/** What's new at a span since an earlier version of its committed lines (the evidence diff, RUNTIME-EVIDENCE.md *Not
 *  built*): a statement that runs now, a value's new types or nullish now, a branch's arms taken now, a function's new
 *  kinds of impurity. Only what's new: what was seen stays seen while a span's code is the same (its counts are strict),
 *  and more runs alone (a floor crossed) say nothing changed. */
export type StableChange = { "span": string } & (
	| { "kind": "reached"; "ran": true }
	| { "kind": "value"; "tags": string[]; "nullish": boolean }
	| { "kind": "branch"; "taken": number[] }
	| { "kind": "purity"; "impure": (keyof PurityCounts)[] }
);

/** What changed at each span in both `before` and `after` (a span only in one is code that's new or gone, not behavior
 *  that changed). */
export function stableChanges(before: StableObservation[], after: StableObservation[]): StableChange[] {
	const earlier = new Map(before.map((each) => [each.kind + " " + each.span, each]));

	return after.flatMap((now): StableChange[] => {
		const was = earlier.get(now.kind + " " + now.span);

		if (was === undefined) {
			return [];
		}

		if (now.kind === "reached" && was.kind === "reached") {
			return now.ran && !was.ran
				? [
						{ "span": now.span, "kind": "reached", "ran": true }
					]
				: [];
		}

		if (now.kind === "value" && was.kind === "value") {
			const tags = now.tags.filter((tag) => !was.tags.includes(tag));
			const nullish = now.nullish && !was.nullish;

			return tags.length > 0 || nullish
				? [
						{
							"span": now.span,
							"kind": "value",
							"tags": tags,
							"nullish": nullish
						}
					]
				: [];
		}

		if (now.kind === "branch" && was.kind === "branch") {
			const taken = now.taken.filter((arm) => !was.taken.includes(arm));

			return taken.length > 0
				? [
						{ "span": now.span, "kind": "branch", "taken": taken }
					]
				: [];
		}

		if (now.kind === "purity" && was.kind === "purity") {
			const impure = now.impure.filter((kind) => !was.impure.includes(kind));

			return impure.length > 0
				? [
						{ "span": now.span, "kind": "purity", "impure": impure }
					]
				: [];
		}

		return [];
	});
}

/** One function's run, as a run reports it: its calls, how many were impure each way, and the first impurity. */
export interface PurityReport extends PurityCounts { "span": string; "calls": number; "first"?: PurityObservation["first"]; "unseen"?: string }

/** One run's functions of a file, folded in: each that ran adds its calls and impure calls to its strict counts, and
 *  keeps the first impurity and the first unwatched call ever seen; its faded weight is its calls. A function that
 *  didn't run this time only fades. */
export function foldPurity(known: Observation[], reports: PurityReport[], run: { "id": string; "at": string }, halfLife = HALF_LIFE_RUNS): Observation[] {
	const add = (left: PurityCounts, right: PurityCounts): PurityCounts => ({
		"write": left.write + right.write,
		"effect": left.effect + right.effect,
		"nondeterministic": left.nondeterministic + right.nondeterministic,
		"unwatched": left.unwatched + right.unwatched
	});

	return fold<PurityObservation, PurityReport>("purity", known, reports, run, halfLife, (left, right) => ({
		...left,
		...add(left, right),
		"calls": left.calls + right.calls,
		...left.first ?? right.first
			? { "first": left.first ?? right.first }
			: {},
		...left.unseen ?? right.unseen
			? { "unseen": left.unseen ?? right.unseen }
			: {}
	}), (before, report, fade) => {
		const first = before?.first ?? report.first;
		const unseen = before?.unseen ?? report.unseen;

		return {
			"w": (before?.w ?? 0) * fade + report.calls,
			"ever": (before?.ever ?? 0) + 1,
			"calls": (before?.calls ?? 0) + report.calls,
			...add(before ?? {
				"write": 0,
				"effect": 0,
				"nondeterministic": 0,
				"unwatched": 0
			}, report),
			...first === undefined
				? {}
				: { "first": first },
			...unseen === undefined
				? {}
				: { "unseen": unseen }
		};
	});
}

/** One function's time in a run's profiles: its own, with what it called, how long the profiles sampled, and its callers
 *  and callees, each by its ms. */
export interface TimeReport { "span": string; "selfMs": number; "totalMs": number; "profiledMs": number; "callers": Record<string, number>; "callees": Record<string, number> }

/** One run's profiles of a file, folded in: each function they sampled adds its time; one they didn't only fades (it
 *  didn't take time this run). Only a run that profiled the file folds its times: one that didn't says nothing of them. */
export function foldTimes(known: Observation[], reports: TimeReport[], run: { "id": string; "at": string }, halfLife = HALF_LIFE_RUNS): Observation[] {
	return fold<TimeObservation, TimeReport>("time", known, reports, run, halfLife, (left, right) => ({
		"span": left.span,
		"selfMs": left.selfMs + right.selfMs,
		"totalMs": left.totalMs + right.totalMs,
		"profiledMs": Math.max(left.profiledMs, right.profiledMs),
		"callers": mergeTags(left.callers, right.callers),
		"callees": mergeTags(left.callees, right.callees)
	}), (before, report, fade) => {
		const faded = (counts: Record<string, number> | undefined): Record<string, number> => Object.fromEntries(Object.entries(counts ?? {}).map(([name, ms]) => [name, ms * fade]));

		return {
			"w": (before?.w ?? 0) * fade + report.selfMs,
			"ever": (before?.ever ?? 0) + 1,
			"totalMs": (before?.totalMs ?? 0) * fade + report.totalMs,
			"profiledMs": (before?.profiledMs ?? 0) * fade + report.profiledMs,
			"callers": mergeTags(faded(before?.callers), report.callers),
			"callees": mergeTags(faded(before?.callees), report.callees)
		};
	});
}

// ── samples: the values themselves, on this machine only ──

/** A few distinct primitives seen at a value site — "only ever `"left"` or `"right"`" — kept in `.silo/local/` on the
 *  machine that saw them: values can be tokens, emails or anything else, so they're never committed. */
export interface Samples { "span": string; "values": (string | number | boolean)[] }

/** At most this many distinct values a site keeps, the newest first. */
export const MAX_SAMPLES = 5;

/** The samples in a samples file, junk skipped. */
export function parseSamples(text: string): Samples[] {
	const bySpan = new Map<string, Samples>();

	for (const line of text.split("\n")) {
		try {
			const value = JSON.parse(line) as Partial<Samples>;

			if (typeof value.span === "string" && Array.isArray(value.values)) {
				bySpan.set(value.span, value as Samples);
			}
		} catch { /* not a line of ours */ }
	}

	return [
		...bySpan.values()
	];
}

/** One run's samples folded in: each site's newest distinct values first, MAX_SAMPLES of them. Only spans in `keep`
 *  stay (the file's value evidence: a site whose evidence has faded away takes its samples with it). */
export function foldSamples(known: Samples[], reports: Samples[], keep: Set<string>): Samples[] {
	const bySpan = new Map(known.map((samples) => [samples.span, samples.values]));

	for (const { span, values } of reports) {
		bySpan.set(span, [
			...new Set([
				...values,
				...bySpan.get(span) ?? []
			])
		].slice(0, MAX_SAMPLES));
	}

	return [...bySpan].filter(([span]) => keep.has(span)).map(([span, values]) => ({ "span": span, "values": values }));
}

/** A samples file's text: one site a line, sorted by span. */
export function samplesText(samples: Samples[]): string {
	return [...samples].sort((left, right) => left.span.localeCompare(right.span)).map((each) => JSON.stringify(each) + "\n").join("");
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// One person, one slug: signed in to the editor (GitHub's noreply address), or in a terminal (their own email).
	assert.equal(userSlug("[user]\n\tname = Ada L\n\temail = 9398474+ada@users.noreply.github.com\n"), "ada");
	assert.equal(userSlug("[user]\n\tname = Ada L\n\temail = ada@example.com\n"), "ada");

	const run = (id: string, endedAt: string, entry: string, effects?: RunEnvelope["effects"]): RunEnvelope => ({
		"type": "run",
		"id": id,
		"title": `node ${entry}`,
		"entry": entry,
		"cwd": "",
		"startedAt": endedAt,
		"endedAt": endedAt,
		"exit": 0,
		"user": "ada",
		"environment": { "runtime": "tsval", "name": "default" },
		"files": {
			[entry]: "0".repeat(40),
			"lib.js": "1".repeat(40)
		},
		...effects === undefined
			? {}
			: { "effects": effects }
	});
	const runs = parseRuns([
		run("a", "2026-10-01T00:00:00.000Z", "app.js", [
			{
				"capability": "fs:read",
				"resource": "/workspace/rates.json",
				"how": "made",
				"calls": 2
			},
			{
				"capability": "net",
				"resource": "api.example.com",
				"how": "denied",
				"calls": 1
			}
		]),
		run("b", "2026-10-03T00:00:00.000Z", "app.js", [
			{
				"capability": "fs:read",
				"resource": "/workspace/rates.json",
				"how": "made",
				"calls": 1
			},
			{
				"capability": "fs:write",
				"resource": "/workspace/out.txt",
				"how": "skipped",
				"calls": 4
			}
		]),
		run("c", "2026-10-02T00:00:00.000Z", "tool.js")
	].map((each) => JSON.stringify(each)).join("\n"));

	// Everything, newest first; the effects added up across runs.
	const all = queryRuns(runs);

	assert.deepEqual(all.runs.map((each) => each.id), ["b", "c", "a"]);
	assert.equal(all.total, 3);
	assert.deepEqual(all.effects[0], {
		"capability": "fs:read",
		"resource": "/workspace/rates.json",
		"how": "made",
		"calls": 3,
		"runs": 2,
		"first": "2026-10-01T00:00:00.000Z",
		"last": "2026-10-03T00:00:00.000Z"
	});

	// A run's line says its version; one of another version isn't read.
	assert.ok(envelopeLine(run("v", "2026-10-01T00:00:00.000Z", "app.js")).startsWith("{\"type\":\"run\",\"version\":1,\"id\":\"v\""));
	assert.deepEqual(parseRuns([
		envelopeLine(run("v", "2026-10-01T00:00:00.000Z", "app.js")),
		JSON.stringify({
			...run("w", "2026-10-01T00:00:00.000Z", "app.js"),
			"version": 99
		})
	].join("\n")).map((each) => each.id), ["v"]);

	// A kind of observation this silo doesn't know, and a field it doesn't, are kept when a run is folded in and written.
	const unknownKind = JSON.stringify({ "span": "f", "kind": "shape", "lastAt": "2026-10-01T00:00:00.000Z" });
	const marked = [
		{
			...foldReached([], [
				{ "span": "f", "count": 1 }
			], { "id": "r0", "at": "2026-10-01T00:00:00.000Z" })[0],
			"note": "kept"
		}
	];
	const written = evidenceText(foldReached(parseEvidence(evidenceText(marked) + unknownKind + "\n"), [
		{ "span": "f", "count": 2 }
	], { "id": "r1", "at": "2026-10-02T00:00:00.000Z" }), evidenceText(marked) + unknownKind + "\n");

	assert.deepEqual(written.split("\n").filter(Boolean).map((line) => [JSON.parse(line).kind, JSON.parse(line).note]), [
		["reached", "kept"],
		["shape", undefined]
	]);

	// A function's runs, folded: calls and impure calls add up, the first impurity stays the first, and it fades.
	const purity = (calls: number, extra: Partial<PurityReport> = {}): PurityReport => ({
		"span": "f",
		"calls": calls,
		"write": 0,
		"effect": 0,
		"nondeterministic": 0,
		"unwatched": 0,
		...extra
	});
	const once = foldPurity([], [
		purity(3)
	], { "id": "r1", "at": "2026-10-01T00:00:00.000Z" });
	const twice = foldPurity(once, [
		purity(2, {
			"write": 1,
			"first": { "kind": "write", "what": "total" }
		}),
		purity(1, {
			"write": 1,
			"first": { "kind": "write", "what": "other" }
		})
	], { "id": "r2", "at": "2026-10-02T00:00:00.000Z" }) as PurityObservation[];

	assert.deepEqual([
		twice[0].calls,
		twice[0].write,
		twice[0].first?.what,
		twice[0].ever
	], [6, 2, "total", 2]);
	assert.ok(Math.abs(twice[0].w - (3 * 2 ** (-1 / HALF_LIFE_RUNS) + 3)) < 1e-9);
	assert.deepEqual(parseEvidence(evidenceText(twice)), twice, "a purity line reads back");

	// Stable lines: a run that behaves as the ones before changes no committed line; one that doesn't is the diff.
	const ran = (id: number) => ({ "id": `r${String(id)}`, "at": `2026-11-26T00:00:0${String(id)}.000Z` });
	const behaving = (known: Observation[], id: number, arms: number[]): Observation[] => foldBranches(foldValues(foldReached(known, [
		{ "span": "s", "count": 2 },
		{ "span": "dead", "count": 0 }
	], ran(id)), [
		{
			"span": "v",
			"seen": 4,
			"nullish": 0,
			"tags": { "string": 4 }
		}
	], ran(id)), [
		{ "span": "b", "arms": arms }
	], ran(id));
	const fourth = [1, 2, 3, 4].reduce<Observation[]>((known, id) => behaving(known, id, [0, 3]), []);
	const fifth = behaving(fourth, 5, [0, 3]);

	assert.notEqual(evidenceText(fifth), evidenceText(fourth), "the machine's counts move with every run");
	assert.equal(stableText(stableOf(fifth)), stableText(stableOf(fourth)), "what's committed doesn't, when it behaves the same");
	assert.deepEqual(stableOf(fourth).map((each) => [each.kind, each.span, each.runs]), [
		["reached", "s", 3],
		["reached", "dead", 3],
		["value", "v", 3],
		["branch", "b", 3]
	], "four runs rest on the floor of 3");
	assert.deepEqual(stableOf(fourth).find((each) => each.span === "dead"), {
		"span": "dead",
		"key": "bablr1",
		"runs": 3,
		"kind": "reached",
		"ran": false
	});

	const otherArm = behaving(fifth, 6, [1, 3]);
	const changed = stableText(stableOf(otherArm)).split("\n").filter((line) => !stableText(stableOf(fifth)).split("\n").includes(line));

	assert.deepEqual(changed, ["{\"span\":\"b\",\"key\":\"bablr1\",\"runs\":3,\"kind\":\"branch\",\"taken\":[0,1]}"], "an arm taken for the first time: that line, and only it");
	assert.deepEqual(parseStable(stableText(stableOf(otherArm))), stableOf(otherArm).toSorted((one, other) => (one.kind + " " + one.span).localeCompare(other.kind + " " + other.span)), "stable lines read back");
	assert.deepEqual(parseStable(evidenceText(otherArm)), [], "a line from before stable lines (with lastAt) isn't one");

	const others = "{\"span\":\"b\",\"key\":\"bablr1\",\"runs\":3,\"kind\":\"branch\",\"taken\":[0,1],\"why\":\"a later silo's\"}\n{\"span\":\"x\",\"key\":\"bablr1\",\"runs\":1,\"kind\":\"shape\",\"note\":\"kept\"}\n";

	assert.deepEqual(stableText(stableOf(otherArm), others).split("\n").filter((line) => line.includes("\"why\"") || line.includes("\"shape\"")), ["{\"span\":\"x\",\"key\":\"bablr1\",\"runs\":1,\"kind\":\"shape\",\"note\":\"kept\"}", "{\"span\":\"b\",\"key\":\"bablr1\",\"runs\":3,\"kind\":\"branch\",\"taken\":[0,1],\"why\":\"a later silo's\"}"].toSorted((one, other) => (JSON.parse(one).kind + " " + JSON.parse(one).span).localeCompare(JSON.parse(other).kind + " " + JSON.parse(other).span)), "what it doesn't know stays: a kind, and a field on a line it rewrites");
	assert.equal(stableOf(foldTimes([], [
		{
			"span": "f",
			"selfMs": 3,
			"totalMs": 5,
			"profiledMs": 100,
			"callers": {},
			"callees": {}
		}
	], ran(1))).length, 0, "time isn't committed");
	assert.deepEqual([0, 1, 2, 3, 9, 10, 99, 100, 5000].map(floorOf), [0, 1, 1, 3, 3, 10, 30, 100, 100]);

	// Claims: a line claims what its counts back once they pass the bar (30 runs, 100 tries), and loses it when a run
	// breaks it; a statement that never ran rests on the runs that reported it, which don't fade.
	const thirty = Array.from({ "length": 30 }, (_, index) => index + 1).reduce<Observation[]>((known, id) => behaving(known, id, [0, 4]), []);
	const claims = (known: Observation[]): Record<string, string | undefined> => Object.fromEntries(stableOf(known).map((each) => [each.span, each.claim]));

	assert.deepEqual(claims(fourth), {
		"s": undefined,
		"dead": undefined,
		"v": undefined,
		"b": undefined
	}, "four runs claim nothing");
	assert.deepEqual(claims(thirty), {
		"s": undefined,
		"dead": "neverRan",
		"v": "neverNullish",
		"b": "onlyArm"
	}, "thirty runs and 120 tries: each claims what it never did");
	assert.equal((thirty.find((each) => each.span === "dead") as ReachedObservation).tried, 30);
	assert.deepEqual(stableOf(thirty).find((each) => each.span === "dead"), {
		"span": "dead",
		"key": "bablr1",
		"runs": 30,
		"claim": "neverRan",
		"kind": "reached",
		"ran": false
	}, "and rests on 30");
	assert.equal(claims(Array.from({ "length": 29 }, (_, index) => index + 1).reduce<Observation[]>((known, id) => behaving(known, id, [0, 4]), [])).dead, undefined, "29 runs don't");

	const broken = foldBranches(foldValues(thirty, [
		{
			"span": "v",
			"seen": 1,
			"nullish": 1,
			"tags": { "null": 1 }
		}
	], ran(31)), [
		{
			"span": "b",
			"arms": [1, 0]
		}
	], ran(31));

	assert.deepEqual([claims(broken).v, claims(broken).b, claims(broken).dead], [undefined, undefined, "neverRan"], "a run that breaks a claim takes it away; the rest stay");
	assert.equal(stableOf(foldValues([], [
		{
			"span": "v",
			"seen": 99,
			"nullish": 0,
			"tags": {}
		}
	], ran(1))).find((each) => each.span === "v")?.claim, undefined, "99 values in one run: too few runs");
	assert.equal(claimOf({
		...foldPurity([], [
			purity(100)
		], ran(1))[0],
		"ever": 30
	}), "pure");
	assert.equal(claimOf({
		...foldPurity([], [
			purity(100, { "unwatched": 1 })
		], ran(1))[0],
		"ever": 30
	}), undefined, "calls into code runs can't see: not claimed pure");
	assert.ok(stableText(stableOf(thirty)).includes("\"claim\":\"neverNullish\""), "a claim is written");
	assert.deepEqual(parseStable(stableText(stableOf(thirty))).find((each) => each.span === "v")?.claim, "neverNullish", "and read back");

	// The evidence diff: what's new at a span in both, nothing for more of the same or for code new or gone.
	const committedBefore: StableObservation[] = [
		{
			"span": "b",
			"key": "bablr1",
			"runs": 3,
			"kind": "branch",
			"taken": [1]
		},
		{
			"span": "v",
			"key": "bablr1",
			"runs": 3,
			"kind": "value",
			"tags": ["object"],
			"nullish": false
		},
		{
			"span": "s",
			"key": "bablr1",
			"runs": 3,
			"kind": "reached",
			"ran": false
		},
		{
			"span": "gone",
			"key": "bablr1",
			"runs": 1,
			"kind": "reached",
			"ran": true
		}
	];
	const committedNow: StableObservation[] = [
		{
			"span": "b",
			"key": "bablr1",
			"runs": 10,
			"kind": "branch",
			"taken": [0, 1]
		},
		{
			"span": "v",
			"key": "bablr1",
			"runs": 10,
			"kind": "value",
			"tags": ["null", "object"],
			"nullish": true
		},
		{
			"span": "s",
			"key": "bablr1",
			"runs": 10,
			"kind": "reached",
			"ran": true
		},
		{
			"span": "new",
			"key": "bablr1",
			"runs": 1,
			"kind": "reached",
			"ran": true
		}
	];

	assert.deepEqual(stableChanges(committedBefore, committedNow), [
		{
			"span": "b",
			"kind": "branch",
			"taken": [0]
		},
		{
			"span": "v",
			"kind": "value",
			"tags": ["null"],
			"nullish": true
		},
		{ "span": "s", "kind": "reached", "ran": true }
	]);
	assert.deepEqual(stableChanges(committedNow, committedNow.map((each) => ({ ...each, "runs": 30 }))), [], "more runs of the same: nothing changed");
	assert.equal((foldPurity(twice, [], { "id": "r3", "at": "2026-10-03T00:00:00.000Z" })[0] as PurityObservation).calls, 6, "a function that didn't run keeps its counts, fading");

	// What tests reached: a run puts its tests on the statements they reached, its next run moves them to what they
	// reach then, and a statement a test reached outlasts the runs that fade it, until that test runs again.
	const tabs = reachKey("src/tabs.test.ts", "Tabs › opens a file beside");
	const find = reachKey("src/find.test.ts", "Find › finds");
	const first = reachedBy(foldReached([], [
		{ "span": "open", "count": 1 },
		{ "span": "split", "count": 1 }
	], ran(1)), new Set([tabs, find]), {
		"open": [tabs, find],
		"split": [tabs]
	});
	const faded = Array.from({ "length": 100 }, (_, index) => index + 2).reduce((known, id) => foldReached(known, [
		{ "span": "open", "count": 1 }
	], ran(id)), first);
	const byOf = (known: Observation[]) => Object.fromEntries(stableOf(known).map((each) => [
		each.span,
		each.kind === "reached"
			? each.by
			: undefined
	]));

	assert.deepEqual(byOf(faded), {
		"open": [find, tabs].toSorted(),
		"split": [tabs]
	});
	assert.deepEqual(byOf(reachedBy(foldReached(faded, [
		{ "span": "open", "count": 1 }
	], ran(102)), new Set([tabs]), {
		"open": [tabs]
	})), {
		"open": [find, tabs].toSorted(),
		"split": undefined
	}, "split: its test went elsewhere");
	assert.ok(stableText(stableOf(first)).includes(`"by":${JSON.stringify([find, tabs].toSorted())}`), "the committed line names them");
	assert.deepEqual(byOf(reachedBy(foldReached(fromStable(parseStable(stableText(stableOf(first)))), [
		{ "span": "open", "count": 1 }
	], ran(2)), new Set([find]), {
		"open": [find]
	})), {
		"open": [find, tabs].toSorted(),
		"split": [tabs]
	}, "a machine with no counts of its own keeps what others reached");

	// An environment's tests: a merge's two lines for one test read as its latest run's.
	const reacher = {
		"key": tabs,
		"file": "src/tabs.test.ts",
		"name": "Tabs › opens a file beside",
		"at": "2026-12-03T10:00:00.000Z",
		"files": ["src/tabs.ts"]
	};

	assert.deepEqual(parseReachers(reachersText([reacher]) + reachersText([
		{ ...reacher, "at": "2026-12-04T10:00:00.000Z", "files": [] }
	])), [
		{ ...reacher, "at": "2026-12-04T10:00:00.000Z", "files": [] }
	]);

	// A function's time in the runs that profiled it: its own and with what it called add up, faded, against how long
	// the profiles sampled; its callers and callees by name; one a later profile didn't sample only fades.
	const time = (selfMs: number, callers: Record<string, number> = {}): TimeReport => ({
		"span": "g",
		"selfMs": selfMs,
		"totalMs": selfMs * 2,
		"profiledMs": 5000,
		"callers": callers,
		"callees": { "sqrt": selfMs / 2 }
	});
	const profiled = foldTimes([], [
		time(1000, { "draw": 1000 })
	], { "id": "p1", "at": "2026-10-01T00:00:00.000Z" });
	const again = foldTimes(profiled, [
		time(500, { "draw": 400, "tick": 100 })
	], { "id": "p2", "at": "2026-10-02T00:00:00.000Z" }) as TimeObservation[];
	const fade = 2 ** (-1 / HALF_LIFE_RUNS);

	assert.ok(Math.abs(again[0].w - (1000 * fade + 500)) < 1e-9 && Math.abs(again[0].profiledMs - (5000 * fade + 5000)) < 1e-9);
	assert.deepEqual(Object.keys(again[0].callers).toSorted(), ["draw", "tick"]);
	assert.deepEqual(parseEvidence(evidenceText(again)), again, "a time line reads back");
	assert.ok((foldTimes(again, [], { "id": "p3", "at": "2026-10-03T00:00:00.000Z" })[0] as TimeObservation).w < again[0].w, "one a profile didn't sample fades");

	// The packages a run ran: by name@version, the lockfile's integrity where it names the same install.
	const lock = JSON.stringify({
		"packages": {
			"node_modules/greet": { "version": "1.2.3", "integrity": "sha512-a" },
			"node_modules/greet/node_modules/@scope/inner": { "version": "0.0.9", "integrity": "sha512-b" }
		}
	});

	assert.deepEqual(ranPackages([
		{ "name": "@scope/inner", "version": "0.1.0", "dir": "node_modules/greet/node_modules/@scope/inner" },
		{ "name": "greet", "version": "1.2.3", "dir": "node_modules/greet" },
		{ "name": "bare", "dir": "node_modules/bare" }
	], lock), {
		"bare": {},
		"greet@1.2.3": { "integrity": "sha512-a" },
		"@scope/inner@0.1.0": {}
	}, "a lockfile naming another version gives no integrity");
	assert.deepEqual(ranPackages([
		{ "name": "greet", "version": "1.2.3", "dir": "node_modules/greet" }
	], "not json"), { "greet@1.2.3": {} });

	// A package's calls are its own, apart from the program's same calls.
	const byWhom = queryRuns(parseRuns([
		run("e", "2026-10-05T00:00:00.000Z", "app.js", [
			{
				"capability": "fs:read",
				"resource": "/workspace/a.txt",
				"how": "made",
				"calls": 1
			},
			{
				"capability": "fs:read",
				"resource": "/workspace/a.txt",
				"how": "made",
				"calls": 2,
				"package": "greet@1.2.3"
			}
		])
	].map((each) => JSON.stringify(each)).join("\n")));

	assert.deepEqual(byWhom.effects.map((each) => [each.package, each.calls]), [
		[undefined, 1],
		["greet@1.2.3", 2]
	]);

	// Beyond the baseline: a package's call it doesn't account for — a capability it couldn't do when added (a later
	// version's net, grown in 1.1.0), or a package it doesn't have — and not the program's own, nor what it does account for.
	const baseline = {
		"tool": {
			"version": "1.0.0",
			"caps": ["exec", "fs", "net"],
			"grew": { "net": "1.0.0" }
		}
	};
	const beyond = beyondBaseline(parseRuns([
		{
			...run("f", "2026-10-06T00:00:00.000Z", "app.js", [
				{
					"capability": "exec",
					"resource": "ls",
					"how": "denied",
					"calls": 1,
					"package": "tool@1.1.0"
				},
				{
					"capability": "fs:write",
					"resource": "/workspace/x",
					"how": "denied",
					"calls": 1,
					"package": "tool@1.1.0"
				},
				{
					"capability": "net",
					"resource": "evil.example",
					"how": "made",
					"calls": 2,
					"package": "tool@1.1.0"
				},
				{
					"capability": "fs:read",
					"resource": "/etc/passwd",
					"how": "made",
					"calls": 1,
					"package": "other@2.0.0"
				},
				{
					"capability": "net",
					"resource": "api.example.com",
					"how": "made",
					"calls": 1
				}
			])
		}
	].map((each) => JSON.stringify(each)).join("\n")), baseline);

	assert.deepEqual(beyond.map((each) => [
		each.kind,
		each.package,
		each.capability,
		each.grew,
		each.baseline?.version
	]), [
		[
			"beyond",
			"tool@1.1.0",
			"net",
			"1.0.0",
			"1.0.0"
		],
		[
			"new",
			"other@2.0.0",
			"fs:read",
			undefined,
			undefined
		]
	]);

	// Libraries added: a new one taken as its code is; a new version that can do nothing more takes the old one's
	// place; one that can do more takes it too, what it grew recorded with the version that grew it — outside what's
	// settled, so it asks at the call; one no longer installed stays.
	const synced = syncPackages({
		"tool": {
			"version": "1.0.0",
			"caps": ["exec", "fs"]
		},
		"same": {
			"version": "1.0.0",
			"caps": ["net"]
		},
		"gone": { "version": "1.0.0", "caps": [] }
	}, {
		"tool": {
			"version": "1.1.0",
			"caps": ["exec", "fs:read", "net"]
		},
		"same": {
			"version": "1.2.0",
			"caps": ["net"]
		},
		"fresh": {
			"version": "0.1.0",
			"caps": ["env"]
		}
	});

	assert.deepEqual(synced.changed, {
		"added": ["fresh"],
		"updated": ["same"],
		"grew": ["tool"]
	});
	assert.deepEqual(synced.packages["tool"], {
		"version": "1.1.0",
		"caps": ["exec", "fs", "net"],
		"grew": { "net": "1.1.0" }
	});
	assert.deepEqual(synced.packages["same"], {
		"version": "1.2.0",
		"caps": ["net"]
	});
	assert.deepEqual(synced.packages["gone"], { "version": "1.0.0", "caps": [] });
	assert.ok(!covers(settledCaps(synced.packages["tool"]), "net") && covers(settledCaps(synced.packages["tool"]), "fs:read"), "what grew isn't settled");
	assert.deepEqual(syncPackages(synced.packages, {
		"tool": {
			"version": "1.1.0",
			"caps": ["exec", "fs:read", "net"]
		}
	}).changed, { "added": [], "updated": [], "grew": [] }, "the same version: nothing new");
	assert.deepEqual(syncPackages(synced.packages, {
		"tool": {
			"version": "1.2.0",
			"caps": ["env", "net"]
		}
	}).packages["tool"], {
		"version": "1.2.0",
		"caps": ["env", "exec", "fs", "net"],
		"grew": { "env": "1.2.0", "net": "1.1.0" }
	}, "what grew keeps the version that grew it");
	assert.ok(covers(["net"], "net.ws") && !covers(["fs:read"], "fs:write"));

	// By package: a name (any version, a scope's too) or a name@version.
	const withPackages = parseRuns([
		{
			...run("d", "2026-10-04T00:00:00.000Z", "app.js"),
			"packages": { "greet@1.2.3": {}, "@scope/inner@0.1.0": {} }
		}
	].map((each) => JSON.stringify(each)).join("\n"));

	assert.equal(queryRuns(withPackages, { "package": "greet" }).total, 1);
	assert.equal(queryRuns(withPackages, { "package": "@scope/inner" }).total, 1);
	assert.equal(queryRuns(withPackages, { "package": "greet@1.2.3" }).total, 1);
	assert.equal(queryRuns(withPackages, { "package": "greet@1.2.4" }).total, 0);

	// By file: an entry, or any file a run ran.
	assert.deepEqual(queryRuns(runs, { "file": "tool.js" }).runs.map((each) => each.id), ["c"]);
	assert.equal(queryRuns(runs, { "file": "lib.js" }).total, 3);

	// By effect: `fs` is fs:read and fs:write; a resource by what it contains; only runs with such an effect, only those effects.
	const writes = queryRuns(runs, { "capability": "fs", "how": "skipped" });

	assert.deepEqual(writes.runs.map((each) => each.id), ["b"]);
	assert.deepEqual(writes.effects.map((each) => each.resource), ["/workspace/out.txt"]);
	assert.deepEqual(queryRuns(runs, { "resource": "example.com" }).runs.map((each) => each.id), ["a"]);
	assert.equal(queryRuns(runs, { "capability": "fs:rea" }).total, 0, "a capability is matched whole, or as a family");

	// Since, and a limit (the rollup is over every run that matched).
	assert.deepEqual(queryRuns(runs, { "since": "2026-10-02T00:00:00.000Z" }).runs.map((each) => each.id), ["b", "c"]);

	const newest = queryRuns(runs, { "limit": 1 });

	assert.deepEqual([newest.total, newest.runs.length, newest.effects.find((each) => each.capability === "net")?.runs], [3, 1, 1]);

	// Confidence: clean runs of the version an entry is now raise it; runs of an earlier version count less; a stopped run
	// doesn't count; an entry nobody ran is unproven.
	const toolRun = (id: string, version: string, exit: number, stopped = false): RunEnvelope => ({
		...run(id, "2026-10-04T00:00:00.000Z", "tool:fetch_page"),
		"files": { "tool:fetch_page": version },
		"exit": exit,
		...stopped
			? { "stopped": true }
			: {}
	});
	const clean = Array.from({ "length": 10 }, (_, index) => toolRun("now" + index, "v2", 0));

	assert.deepEqual(confidence(clean, "tool:fetch_page", "v2"), { "band": "trusted", "score": 72, "n": 10 });
	assert.ok(confidence(clean, "tool:fetch_page", "v3").score < confidence(clean, "tool:fetch_page", "v2").score, "an edit fades it");
	assert.equal(confidence(clean, "tool:fetch_page", "v3").band, "provisional");
	assert.deepEqual(confidence([
		...clean,
		toolRun("stop", "v2", 130, true)
	], "tool:fetch_page", "v2"), confidence(clean, "tool:fetch_page", "v2"));
	assert.ok(confidence([
		...clean,
		toolRun("bad", "v2", 1)
	], "tool:fetch_page", "v2").score < 72, "a failure lowers it");
	assert.deepEqual(confidence(clean, "tool:other", "v2"), { "band": "unproven", "score": 0, "n": 0 });

	// The join's reach at the call: the code's use of a package it imports (less what grew), else the whole package.
	const joined = {
		"consumer": {
			".": {
				"tool": {
					"kind": "package",
					"version": "1.0.0",
					"members": ["load"],
					"dynamic": false,
					"caps": ["fs:read", "net"],
					"grew": { "net": "fetchAll" }
				},
				"tool/extra": {
					"kind": "package",
					"version": "1.0.0",
					"members": ["x"],
					"dynamic": false,
					"caps": ["env"]
				}
			}
		},
		"packages": {
			"tool": {
				"version": "1.0.0",
				"caps": ["exec", "fs", "net"]
			},
			"deep": {
				"version": "2.0.0",
				"caps": ["exec"]
			}
		}
	};

	assert.deepEqual(settledReach(joined, "tool"), ["env", "fs:read"], "the join: its subpaths too, less what grew");
	assert.deepEqual(settledReach(joined, "deep"), ["exec"], "a package only a dependency uses: the whole package");
	assert.equal(settledReach(joined, "absent"), undefined);

	// The code's use growing: a member it started using that reaches more grows (with that member); a new use of a
	// package it had grows; a package just added is taken as it is; a capability no longer reached drops out.
	const entry = (members: string[], caps: string[], extra: Partial<WsConsumer[string]> = {}): WsConsumer[string] => ({
		"kind": "package",
		"version": "1.0.0",
		"members": members,
		"dynamic": false,
		"caps": caps,
		...extra
	});
	const before = {
		".": {
			"tool": entry(["load"], ["fs:read"]),
			"other": entry(["a"], ["exec"], {
				"grew": { "exec": "a" }
			})
		}
	};
	const grown = syncConsumer(before, {
		".": {
			"tool": entry(["load", "fetchAll"], ["fs:read", "net"]),
			"other": entry(["b"], ["env"]),
			"fresh": entry(["go"], ["net"]),
			"known": entry(["run"], ["exec"])
		}
	}, new Set(["fresh"]));

	assert.deepEqual(grown.consumer["."]["tool"].grew, { "net": "fetchAll" });
	assert.equal(grown.consumer["."]["other"].grew?.["exec"], undefined, "no longer reached: no longer grown");
	assert.deepEqual(grown.consumer["."]["other"].grew, { "env": "b" });
	assert.equal(grown.consumer["."]["fresh"].grew, undefined, "a package just added: taken as it is");
	assert.deepEqual(grown.consumer["."]["known"].grew, { "exec": "run" }, "a new use of a package it had");
	assert.deepEqual(grown.grew.sort(), [". known", ". other", ". tool"]);
	assert.deepEqual(syncConsumer(undefined, {
		".": {
			"tool": entry(["load"], ["net"])
		}
	}).consumer["."]["tool"].grew, undefined, "the baseline being made: nothing grows");
	assert.deepEqual(syncConsumer(grown.consumer, grown.consumer).grew, [], "nothing new: nothing grows again");

	// Read from more files than before (`seen`: the use from the files read both times): only that can grow; a use or
	// members only the files read for the first time bring are taken as they are.
	const wider = syncConsumer(before, {
		".": {
			"tool": entry(["load", "fetchAll"], ["fs:read", "net"]),
			"other": entry(["a"], ["exec"]),
			"late": entry(["go"], ["net"])
		}
	}, new Set(), {
		".": {
			"tool": entry(["load"], []),
			"other": entry(["a", "c"], [])
		}
	});

	assert.equal(wider.consumer["."]["tool"].grew, undefined, "fetchAll only from a file read for the first time: taken as it is");
	assert.equal(wider.consumer["."]["late"].grew, undefined, "a use only those files have: taken as it is");
	assert.deepEqual(wider.consumer["."]["other"].grew, { "exec": "a" }, "what grew before stays grown");
	assert.deepEqual(syncConsumer(before, {
		".": {
			"tool": entry(["load"], ["fs:read", "net"], { "version": "2.0.0" })
		}
	}).consumer["."]["tool"].grew, { "net": "2.0.0" }, "a version that reaches more grows, with the version");

	// What to slice: a use unchanged since a baseline with joins keeps its join; any other is read, `*` when dynamic.
	const kept = {
		"consumer": {
			".": {
				"tool": entry(["load"], ["fs:read"]),
				"@s/p/sub": entry(["x"], ["env"])
			}
		},
		"join": JOIN
	};
	const now = {
		".": {
			"tool": entry(["load"], []),
			"@s/p/sub": entry(["x"], [], { "version": "2.0.0" }),
			"dyn": entry([], [], { "dynamic": true }),
			"node:fs": {
				"kind": "builtin" as const,
				"members": ["readFileSync"],
				"dynamic": false,
				"caps": ["fs:read"]
			}
		}
	};
	const wanted = joinsWanted(now, kept);

	assert.deepEqual(now["."]["tool"].caps, ["fs:read"], "the same use of the same version: its join kept");
	assert.deepEqual([...wanted], [
		[
			"@s/p",
			[
				{
					"workspace": ".",
					"spec": "@s/p/sub",
					"members": ["x"]
				}
			]
		],
		[
			"dyn",
			[
				{
					"workspace": ".",
					"spec": "dyn",
					"members": ["*"]
				}
			]
		]
	]);
	assert.equal(joinsWanted(structuredClone(now), { ...kept, "join": undefined }).size, 3, "no join mark: nothing kept");
	assert.equal(joinedBefore({ "consumer": {}, "join": JOIN }), undefined, "an empty consumer wasn't read: nothing grows from it");
	assert.equal(joinedBefore({ "consumer": kept.consumer }), undefined, "no join mark: nothing grows from it");
	assert.equal(joinedBefore(kept), kept.consumer);
}
