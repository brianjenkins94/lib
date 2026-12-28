/**
 * silo — the run ledger, read and written. Every run is kept on the machine that ran it, once, whole and compacted, in
 * `.silo/local/runs/<user>/`; a commit shares what they add in `.silo/runs/<user>.jsonl` (./reduce). The editor, a command
 * line and an MCP server keep theirs the same way. This also says what a Node process runs on and who runs it. How far to trust what
 * an entry does is `./evidence`'s `confidence`, over the envelopes read here. (What a person allows always is a rule in
 * their policy — `.silo/policy/<user>.json`, ./policy — and what they answer at a call is recorded in the run.)
 */

import type { Environment, RunEnvelope } from "./evidence.js";
import type { SiloPaths } from "./paths.js";

import * as os from "node:os";
import * as path from "node:path";

import { compact, open } from "@brianjenkins94/util/clp";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { sleep } from "@brianjenkins94/util/sleep";

import { parseRuns, userSlug } from "./evidence.js";
import { keptRunsDir, slug } from "./layout.js";
import { ensureSiloDir, siloPaths } from "./paths.js";

// How many files of one run each there are before they're packed into one: small enough to read them all, and a thousand
// runs take 2.6 MB a file each and 0.4 MB together.
const MANY = 50;
const COMPACTED = ".clp";
const PACK = "pack-";

interface Found { "runs": Map<string, RunEnvelope>; "files": Map<string, number> }

// A folder's runs, each once: a file of its own is a run as it was last kept, whatever an older pack has. A pack made since
// the folder was listed took files with it, so it's listed again.
async function foundIn(folder: string, wanted: (name: string) => boolean, without: string[] = []): Promise<Found> {
	const names = fs.existsSync(folder)
		? fs.readdirSync(folder).filter((name) => name.endsWith(COMPACTED) && wanted(name))
		: [];
	const files = new Map<string, number>();
	const read = await Promise.all(names.map(async function(name) {
		const file = path.join(folder, name);

		try {
			const { mtimeMs } = fs.statSync(file);
			const runs = await (await open(new Uint8Array(await fs.readFile(file, { "encoding": null })))).records(without) as unknown as RunEnvelope[];

			files.set(file, mtimeMs);

			return {
				"packed": name.startsWith(PACK),
				"runs": runs
			};
		} catch (error) {
			if (!fs.existsSync(file)) {
				return undefined;
			}

			throw new Error(`Unable to read the runs kept in ${file}.`, { "cause": error });
		}
	}));

	if (read.includes(undefined)) {
		return foundIn(folder, wanted, without);
	}

	const runs = new Map<string, RunEnvelope>();

	for (const { packed, "runs": its } of read.toSorted((one, other) => Number(other.packed) - Number(one.packed))) {
		for (const run of its) {
			if (!packed || (runs.get(run.id)?.endedAt ?? "") <= run.endedAt) {
				runs.set(run.id, run);
			}
		}
	}

	return { "runs": runs, "files": files };
}

// (Windows won't put a file in the place of one that's being read, which is over in a moment)
const TRIES = 100;

async function replace(from: string, to: string, tries = TRIES): Promise<void> {
	try {
		await fs.rename(from, to);
	} catch (error) {
		if (tries === 0 || !["EACCES", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code)) {
			throw error;
		}

		await sleep(10);
		await replace(from, to, tries - 1);
	}
}

// (whole or not there: another process can be reading the folder)
async function put(file: string, runs: RunEnvelope[]): Promise<void> {
	await fs.mkdir(path.dirname(file), { "recursive": true });

	const written = `${file}.${crypto.randomUUID()}.tmp`;

	await fs.writeFile(written, await compact(runs));
	await replace(written, file);
}

const folderOf = (paths: SiloPaths, user: string): string => path.join(paths.root, ...keptRunsDir(user).split("/"));

const inOrder = (runs: Iterable<RunEnvelope>): RunEnvelope[] => [...runs].toSorted((one, other) => one.endedAt.localeCompare(other.endedAt));

// Where a run's kept: a file of its own, so keeping one touches no other, and keeping it again replaces it.
export const keptRunFile = (paths: SiloPaths, run: Pick<RunEnvelope, "id" | "user">): string => path.join(folderOf(paths, run.user), (slug(run.id) ?? "run") + COMPACTED);

// Keep one run, whole, on this machine. A commit shares what it adds (./reduce), unless it says it's `local`.
export async function keepRun(paths: SiloPaths, run: RunEnvelope): Promise<void> {
	await ensureSiloDir(paths);
	await put(keptRunFile(paths, run), [run]);
}

// The runs kept on this machine, a user's or everyone's, oldest first; without the fields named, which aren't read.
export async function keptRuns(paths: SiloPaths, user?: string, without: string[] = []): Promise<RunEnvelope[]> {
	const users = user === undefined
		? [paths.localRuns].filter((folder) => fs.existsSync(folder)).flatMap((folder) => fs.readdirSync(folder)).map((name) => path.join(paths.localRuns, name)).filter((folder) => fs.statSync(folder).isDirectory())
		: [
				folderOf(paths, user)
			];
	const found = await Promise.all(users.map(async (folder) => foundIn(folder, () => true, without)));

	return inOrder(found.flatMap(({ runs }) => [
		...runs.values()
	]));
}

// Every run this machine has, oldest first: what everyone's shared, and its own, each once, as it ended where it's here.
export async function allRuns(paths: SiloPaths, without: string[] = []): Promise<RunEnvelope[]> {
	const shared = fs.existsSync(paths.runs)
		? fs.readdirSync(paths.runs).filter((name) => name.endsWith(".jsonl")).flatMap((name) => parseRuns(fs.readFileSync(path.join(paths.runs, name))))
		: [];

	return inOrder(new Map([
		...shared,
		...await keptRuns(paths, undefined, without)
	].map((run) => [run.id, run])).values());
}

// Pack a user's runs together: those with a file each, once there are many; or, given which to `keep`, all of them, and the
// rest go. A pack is a new file, and what it took goes after it's written, but for a run that's been kept again since: so
// two processes packing at once lose none, and a run in both is still one run.
export async function packRuns(paths: SiloPaths, user: string, keep?: (run: RunEnvelope) => boolean): Promise<void> {
	const folder = folderOf(paths, user);
	const { runs, files } = await foundIn(folder, (name) => keep !== undefined || !name.startsWith(PACK));
	const kept = inOrder(runs.values()).filter((run) => keep?.(run) ?? true);

	if (keep === undefined
		? files.size <= MANY
		: files.size <= 1 && kept.length === runs.size) {
		return;
	}

	if (kept.length > 0) {
		await put(path.join(folder, PACK + crypto.randomUUID() + COMPACTED), kept);
	}

	for (const [file, mtimeMs] of files) {
		if (fs.statSync(file, { "throwIfNoEntry": false })?.mtimeMs === mtimeMs) {
			await fs.rm(file, { "force": true });
		}
	}
}

/** What this Node process runs on: Node's major version, the OS family, its cores and memory, and the machine's name
 *  (`SILO_MACHINE`, else `default` — a name its user chose, never a fingerprint). */
export function nodeEnvironment(): Environment {
	const family: Record<string, string> = {
		"darwin": "macos",
		"win32": "windows",
		"linux": "linux",
		"android": "android"
	};

	return {
		"runtime": "node",
		"engine": "node-" + process.versions.node.split(".")[0],
		"os": family[process.platform] ?? "unknown",
		"cores": os.availableParallelism(),
		"memoryGb": Math.round(os.totalmem() / 2 ** 30),
		"name": process.env["SILO_MACHINE"] ?? "default"
	};
}

/** Who runs things in `root`, as git knows them (`userSlug`): the repo's own config first, then the user's global one. */
export function gitUser(root: string): string | undefined {
	const repo = fs.closest(root, (directory) => fs.existsSync(path.join(directory, ".git")));
	const configs = [
		repo === undefined
			? undefined
			: path.join(repo, ".git", "config"),
		path.join(os.homedir(), ".gitconfig")
	];

	for (const config of configs) {
		try {
			const user = config === undefined
				? undefined
				: userSlug(fs.readFileSync(config));

			if (user !== undefined) {
				return user;
			}
		} catch { /* no such config */ }
	}

	return undefined;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const root = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-runs-"));
	const { storedRuns } = await import("./evidence.js");
	const store = siloPaths(root);
	const run = (id: string, user: string): RunEnvelope => ({
		"type": "run",
		"id": id,
		"title": "fetch_page",
		"entry": "tool:fetch_page",
		"cwd": "",
		"startedAt": "2026-10-12T00:00:00.000Z",
		"endedAt": "2026-10-12T00:00:01.000Z",
		"exit": 0,
		"user": user,
		"environment": nodeEnvironment(),
		"files": { "tool:fetch_page": "abc123" }
	});

	try {
		// A run is kept whole in a file of its own, and kept again it's replaced. One that's never shared says so.
		const mine = async (without?: string[]) => (await keptRuns(store, "ada", without)).map(({ environment, ...rest }) => rest);
		const { "environment": _, ...first } = run("a", "ada");

		await keepRun(store, run("a", "ada"));
		await keepRun(store, {
			...run("a", "ada"),
			"exit": 1
		});
		await keepRun(store, {
			...run("b", "ada"),
			"local": true,
			"endedAt": "2026-10-12T00:00:02.000Z"
		});
		await keepRun(store, run("c", "grace"));
		assert.deepEqual(await mine(), [
			{ ...first, "exit": 1 },
			{
				...first,
				"id": "b",
				"endedAt": "2026-10-12T00:00:02.000Z",
				"local": true
			}
		]);
		assert.deepEqual((await mine(["files"])).map((each) => each.files), [undefined, undefined]);
		assert.equal((await keptRuns(store)).length, 3);

		// Many are packed together, by two processes at once here, with one kept again meanwhile, and each is still there once.
		const many = Array.from({ "length": 120 }, (_run, index) => `m${String(index).padStart(3, "0")}`);

		await Promise.all(many.map(async (id) => keepRun(store, run(id, "ada"))));
		await Promise.all([
			packRuns(store, "ada"),
			packRuns(store, "ada"),
			keepRun(store, {
				...run("m007", "ada"),
				"exit": 7
			})
		]);
		assert.ok(fs.readdirSync(path.dirname(keptRunFile(store, run("a", "ada")))).length <= 3);
		assert.deepEqual((await mine()).map((each) => each.id).toSorted(), ["a", "b", ...many]);
		assert.equal((await mine()).find((each) => each.id === "m007").exit, 7);

		// One that's being read is kept again all the same. (none exits 1, as the shared one does below)
		await Promise.all(Array.from({ "length": 20 }, async (_run, index) => (index % 2 === 0
			? keepRun(store, {
					...run("a", "ada"),
					"exit": 2 + index / 2
				})
			: mine())));

		// Told which to keep, the rest go.
		await packRuns(store, "ada", (each) => each.id === "a" || each.local === true);
		assert.deepEqual((await mine()).map((each) => each.id), ["a", "b"]);

		// Every run is what's shared and what's kept here, a run in both once, as it was kept; a collaborator's clone has only
		// what's shared.
		await fs.mkdir(store.runs, { "recursive": true });
		await fs.writeFile(path.join(store.runs, "grace.jsonl"), storedRuns([
			{
				...run("a", "ada"),
				"exit": 1
			},
			run("c", "grace")
		]));
		assert.deepEqual((await allRuns(store)).map((each) => each.id).toSorted(), ["a", "b", "c"]);
		assert.notEqual((await allRuns(store)).find((each) => each.id === "a").exit, 1);
		assert.deepEqual((await allRuns({
			...store,
			"localRuns": path.join(root, "elsewhere")
		})).map((each) => each.id), ["a", "c"]);

		// `.silo/` is seeded as the editor seeds it: `/local/` ignored, JSONL merged by line.
		assert.ok(fs.readFileSync(path.join(store.siloDir, ".gitignore")).split("\n").includes("/local/"));
		assert.equal(fs.readFileSync(path.join(store.siloDir, ".gitattributes")), "*.jsonl merge=union\n");

		// A Node process's environment: its class, never a fingerprint.
		const environment = nodeEnvironment();

		assert.equal(environment.runtime, "node");
		assert.match(environment.engine, /^node-\d+$/u);
		assert.equal(environment.name, process.env["SILO_MACHINE"] ?? "default");

		// Who runs things: the repo's own git config first.
		await fs.mkdir(path.join(root, ".git"), { "recursive": true });
		fs.writeFileSync(path.join(root, ".git", "config"), "[core]\n\tbare = false\n[user]\n\tname = Ada Lovelace\n\temail = ada.l@example.com\n");
		assert.equal(gitUser(root), "ada.l");
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
