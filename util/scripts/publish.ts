import type { Decision } from "./release";
import { builtinModules, createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { isCI, isEntry } from "@brianjenkins94/util/env";
import { exec } from "@brianjenkins94/util/exec";
import { find } from "@brianjenkins94/util/find";
import * as fs from "@brianjenkins94/util/fs";
import { HelpRequested, juvy } from "@brianjenkins94/util/juvy";
import { log } from "@brianjenkins94/util/logger";
import { pascalCaseToKebabCase } from "@brianjenkins94/util/text";
import { externalSpecifiers, packageName } from "@brianjenkins94/util/vite/external";
import * as vite from "vite";
import { build } from "./build";
import { COMPONENTS, componentsIn } from "@brianjenkins94/util/vite/plugins/componentPages";
import { buildPage, collectFiles, hasPage, packFiles, pagePath, stagePage, tarballDependencies, unpackFiles, writeFiles } from "./pages";
import { decide, gh, latestPublished, syncRelease, tagPrefix } from "./release";

// util-publish runs in whatever repo invokes it (silo, lib, …) — the root is the cwd, not util's dir.
const __root = process.cwd();

const distDirectory = path.join(__root, "docs");

// util-publish's inputs, resolved ONCE up front and read from `config` below: the `[workspaces...]` positional
// plus the two values that used to be plucked from `process.env` unchecked. `owner` has no default on purpose —
// the published name is `@<owner>/<pkg>`, and a missing var silently shipped `@undefined/util`. CI gets
// GITHUB_REPOSITORY_OWNER from Actions; a local run must set it (`GITHUB_REPOSITORY_OWNER=brianjenkins94`).
const config = juvy({
	"workspaces": {
		"format": Array,
		"default": [],
		"positional": "rest",
		"env": false,
		"doc": "Workspaces to build + publish (default: every git-tracked publishable workspace)."
	},
	"owner": {
		"format": String,
		"required": true,
		"env": "GITHUB_REPOSITORY_OWNER",
		"doc": "Scope of the published name, `@<owner>/<pkg>` ($GITHUB_REPOSITORY_OWNER — locally, e.g. GITHUB_REPOSITORY_OWNER=brianjenkins94)."
	},
	"npmToken": {
		"format": String,
		"default": "",
		"env": "NPM_TOKEN",
		"sensitive": true,
		"doc": "npm publish token ($NPM_TOKEN); empty → GitHub-Pages tarball only, no npm publish."
	},
	"release": {
		"format": String,
		"default": "",
		"env": "RELEASE_WORKSPACES",
		"doc": "Workspaces to release in CI, as comma/space-separated globs (`*` spans one path segment, e.g. `packages/*`; `.` is the repo root) ($RELEASE_WORKSPACES). In CI, only these publish."
	}
});

/** One released package on the generated Pages index. */
interface IndexEntry {
	"workspace": string;
	"name": string;
	"description"?: string;
	"decision": Decision;
	/** The tag `@latest` serves, or undefined before the first release (then it serves main). */
	"released"?: string;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"]/gu, (character) => ({
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		"\"": "&quot;"
	})[character] ?? character);
}

/**
 * The generated Pages index for a site with no page of its own: per released package, its current release
 * (`@latest`), its prerelease (`@prerelease`, main), and every version on GitHub Releases.
 */
function indexPage(owner: string, repo: string, entries: IndexEntry[]): string {
	const releases = `https://github.com/${owner}/${repo}/releases`;
	const packages = [...entries].sort((left, right) => (left.workspace < right.workspace
		? -1
		: 1)).map(function({ workspace, name, description, decision, released }) {
		const current = released === undefined
			? "none yet &mdash; tracks main"
			: `<a href="${releases}/tag/${encodeURIComponent(released)}"><code>${escapeHtml(released.slice(tagPrefix(workspace).length))}</code></a>`;

		return `
	<h2><code>${escapeHtml(name)}</code></h2>${description === undefined
		? ""
		: `
	<p class="muted">${escapeHtml(description)}</p>`}
	<ul>
		<li><a href="${workspace}@latest.tgz">Current release</a> &mdash; ${current}</li>
		<li><a href="${workspace}@prerelease.tgz">Prerelease (latest from main)</a> &mdash; <code>${escapeHtml(decision.version)}</code></li>
	</ul>
	<p class="muted"><code>pnpm add https://${owner}.github.io/${repo}/${workspace}@latest.tgz</code></p>`;
	}).join("\n");

	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${escapeHtml(repo)}</title>
	<style>
		body { font-family: system-ui, -apple-system, sans-serif; max-width: 42rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.55; color: #1a1a1a; }
		h1 { margin-bottom: 0.25rem; }
		h2 { margin-top: 2rem; font-size: 1.05rem; }
		ul { padding-left: 1.25rem; }
		li { margin: 0.35rem 0; }
		a { color: #0645ad; }
		code { background: #f2f2f2; padding: 0.1rem 0.3rem; border-radius: 3px; }
		.muted { color: #666; font-size: 0.9rem; }
	</style>
</head>
<body>
	<h1>${escapeHtml(repo)}</h1>
	<p class="muted">Packages published from <a href="https://github.com/${owner}/${repo}">${escapeHtml(owner)}/${escapeHtml(repo)}</a>.</p>
${packages}

	<h2>All versions</h2>
	<ul>
		<li><a href="${releases}">GitHub Releases</a> &mdash; every version, date-stamped downloads</li>
	</ul>
</body>
</html>
`;
}

// publish.ts is the `util-publish` CLI. Importing the module (e.g. the publish smoke-test that loads every
// export) must be a no-op and must NOT eagerly parse/validate required CLI inputs — so gate the whole run on
// being the entry point, mirroring build.ts / lint.ts.
if (isEntry(import.meta)) {
	try {
		await config.parse();
		config.validate();
	} catch (error) {
		if (error instanceof HelpRequested) {
			process.stdout.write(error.message + "\n");
			process.exit(0);
		}

	// Bad or missing inputs abort BEFORE any build runs. A hard exit is safe here — nothing is in flight yet;
	// the `exitCode`-only rule at the bottom exists because tarball streams are.
		process.stderr.write((error instanceof Error
			? error.message
			: String(error)) + "\nRun with --help for the inputs.\n");
		process.exit(1);
	}

	const owner: string = config.get("owner");
	const npmToken: string = config.get("npmToken");
	const releaseGlobs: string = config.get("release");
	const releasePatterns = releaseGlobs.split(/[,\s]+/u).filter(Boolean).map((glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, "[^/]+")}$`, "u"));

	// The published name is `@<owner>/<pkg>` — but DON'T double-scope a source name that's ALREADY scoped
	// (a package authored as `@scope/x` publishes as-is). Prepending unconditionally shipped e.g.
	// `@brianjenkins94/@brianjenkins94/hub`, an invalid npm name. Prepend only when unscoped.
	const scopeName = (name: string): string => (name.startsWith("@")
		? name
		: `@${owner}/${name}`);

// fs.glob's `**` never entered dot-directories (.github/, .claude/); find does, so the walks below prune them
// (dot-FILES are already off the table for a `name` glob — `*` doesn't match a leading dot). "." is a root, not hidden.
	function isHidden(entry: string): boolean {
		return entry !== "." && path.basename(entry).startsWith(".");
	}

/**
 * Emit `.d.ts` for a source package so the tarball ships type declarations alongside the esbuild-transpiled
 * `.js` (which carries none). Runs `tsc --emitDeclarationOnly` into a temp dir via a throwaway tsconfig that
 * extends the repo's — inheriting `paths`, `lib`, `target` — then returns the declarations keyed
 * workspace-relative POSIX (`fs.d.ts`, `discovery/cassette.d.ts`) to fold into the file map. Type errors
 * don't block emit (tsc is best-effort). Alias imports like `@brianjenkins94/util/logger` survive verbatim:
 * in the published `@brianjenkins94/util` package they resolve as self-referential subpath imports, so no
 * rewriting is needed. `nestedDirs` (repo-relative) are excluded so a parent never ships a child's types.
 *
 * `rootDir` is the REPO root, not the workspace: a package that imports a sibling's sources (debug-mcp →
 * `../observability/src/arch.ts`) pulls them into the program, and tsc writes a declaration for a file outside
 * `rootDir` next to its SOURCE — litter in the working tree. Under the repo root everything lands in `outDir`, and a
 * sibling's declaration is keyed as the build names its module (`observability/src/arch.d.ts`, the leading `../`
 * dropped, beside `observability/src/arch.js`). Tests aren't shipped, so they aren't declared.
 */
	async function emitDeclarations(workspace: string, nestedDirs: string[], peers?: (specifier: string) => boolean): Promise<{ "inside": Record<string, Buffer>; "outside": Record<string, Buffer> }> {
		const slug = workspace.replace(/[\\/]/gu, "-").replace(/^\.$/u, "root");
		const outDir = path.join(os.tmpdir(), `dts-${slug}-${process.pid}`);
		const configPath = path.join(__root, `.tsconfig.dts.${slug}.json`);

		await fs.writeFile(configPath, JSON.stringify({
			"extends": "./tsconfig.json",
			"compilerOptions": {
				"noEmit": false,
				"declaration": true,
				"emitDeclarationOnly": true,
				"skipLibCheck": true,
				"outDir": outDir,
				"rootDir": __root
			},
			// (a bundled package's siblings by name too: reached through node_modules, tsc takes them for a library's and
			// declares nothing, and their declarations ship here)
			"include": [
				path.join(workspace, "**", "*.ts").replace(/\\/gu, "/"),
				...peers === undefined
					? []
					: Object.keys(JSON.parse(fs.readFileSync(path.join(__root, workspace, "package.json")))["dependencies"] ?? {}).filter((name) => !peers(name)).flatMap((name) => {
							const sibling = path.relative(__root, fs.realpathSync(path.join(__root, workspace, "node_modules", name))).replace(/\\/gu, "/");

							return sibling.includes("node_modules")
								? []
								: [sibling + "/**/*.ts"];
						})
			],
			"exclude": [
				"node_modules",
				"**/node_modules",
				"**/test/**",
				"**/*.test.ts",
				...nestedDirs.map((dir) => dir + "/**")
			]
		}));

		try {
		// tsc exits non-zero on type errors but still emits declarations — best-effort, so ignore both the exit
		// code and a spawn failure. exec auto-shells `npx` (a .cmd shim) on Windows.
			await exec("npx", ["tsc", "-p", configPath], { "cwd": __root }).catch(() => undefined);

			// Repo-relative in outDir → workspace-relative; outside the workspace (a sibling's), its `../` dropped.
			const keyOf = (repoRelative: string) => path.posix.relative(workspace, repoRelative).replace(/^(?:\.\.\/)+/u, "");

			// tsc keeps a relative import as its source wrote it, aimed from the source's place in the repo; in the
			// tarball a sibling's declaration sits at its key instead, so each is re-aimed from this declaration's key
			// to its target's (`../../../packages/theme/src/component` → `../packages/theme/src/component`). Within
			// the workspace the keys are the sources' own places, so those come out as they were.
			const relocate = (text: string, repoRelative: string) => text.replaceAll(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\.?\/[^"']*)\2/gu, (whole, lead: string, quote: string, specifier: string) => {
				const relocated = path.posix.relative(path.posix.dirname(keyOf(repoRelative)), keyOf(path.posix.join(path.posix.dirname(repoRelative), specifier)));

				return lead + quote + (relocated.startsWith(".")
					? relocated
					: "./" + relocated) + quote;
			});

			// A bundled package's bare import of what it bundled has nothing to resolve to in the tarball: it's aimed at the
			// declaration shipped there instead (`theme/component` → `../packages/theme/src/component`). A peer stays as it
			// is, as does anything whose declaration wasn't emitted (`@stitches/core`'s, say: its own package's).
			const requireFrom = createRequire(path.join(__root, workspace, "package.json"));
			const emitted = (source: string) => fs.existsSync(path.join(outDir, source.replace(/\.[^./]+$/u, ".d.ts")));
			const inline = (text: string, repoRelative: string) => (peers !== undefined
				? text.replaceAll(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^."'/][^"']*)\2/gu, (whole, lead: string, quote: string, specifier: string) => {
						if (peers(specifier)) {
							return whole;
						}

						let source: string;

						try {
							source = path.relative(__root, fs.realpathSync(requireFrom.resolve(specifier))).replace(/\\/gu, "/");
						} catch {
							return whole;
						}

						if (!emitted(source)) {
							return whole;
						}

						const aimed = path.posix.relative(path.posix.dirname(keyOf(repoRelative)), keyOf(source.replace(/\.[^./]+$/u, "")));

						return lead + quote + (aimed.startsWith(".")
							? aimed
							: "./" + aimed) + quote;
					})
				: text);

			const declared = await find(outDir).name("*.d.ts").exec(async (absolute): Promise<[string, Buffer]> => {
				const repoRelative = path.relative(outDir, absolute).replace(/\\/gu, "/");

				return [
					path.posix.relative(workspace, repoRelative),
					Buffer.from(inline(relocate(await fs.readFile(absolute), repoRelative), repoRelative))
				];
			}, { "concurrency": 16 });

			return {
				"inside": Object.fromEntries(declared.filter(([key]) => !key.startsWith("../"))),
				"outside": Object.fromEntries(declared.filter(([key]) => key.startsWith("../")).map(([key, content]) => [
					key.replace(/^(?:\.\.\/)+/u, ""),
					content
				]))
			};
		} finally {
			await fs.rm(outDir, { "recursive": true, "force": true });
			await fs.rm(configPath, { "force": true });
		}
	}

	const requested: string[] = config.get("workspaces");

	const buildResults = Object.entries(await build(requested.length > 0
		? requested
		: undefined));
	const workspaces = buildResults.filter(([key, value]) => value === 0).map(([key]) => key);

// Packages whose build failed — collected so the run fails loudly at the end (see the catches below)
// rather than silently shipping a stale tarball. A workspace whose own `build` script exited non-zero
// counts from the start: dropping it quietly is how a broken package once fell through to publishing
// the repo root instead.
	const buildFailures: string[] = buildResults.filter(([key, value]) => value !== 0).map(([key]) => key);

	for (const workspace of buildFailures) {
		console.error(`❌ build script failed for ${workspace}`);
	}

// All git-tracked workspaces (incl. private) — used to keep a parent's source build from slurping a
// nested package's sources (e.g. silo's root tarball must NOT pull in examples/ci-demo or a private
// vscode-in-browser subproject). Each nested package publishes itself.
	const allWorkspaces = (await fs.findWorkspaces()).map((workspace) => workspace.dir);

// Decide whether to publish the repo ROOT. A single-package repo — one whose only sub-package.jsons are
// private (e.g. silo, whose sole sub-package is the private examples/ci-demo) — publishes its root. A
// monorepo with publishable sub-workspaces (e.g. lib → util, packages/*) publishes those and never the
// root. Adding "." AFTER build() — never passing it in — avoids re-running a root `build` that calls build().
	function isPublishable(workspace) {
		try {
			return JSON.parse(fs.readFileSync(path.join(__root, workspace, "package.json")))["private"] !== true;
		} catch {
			return false;
		}
	}

// Decided over EVERY sub-workspace, not just the ones that built: a monorepo whose packages all failed to
// build must fail, not fall back to publishing its root.
	if (!buildResults.some(([workspace]) => workspace !== "." && isPublishable(workspace)) && isPublishable(".")) {
		workspaces.push(".");
	}

	// A package with a page (an `index.html` or a Vite config) publishes it at its path on the site: the package named like
	// the repository at the root, the rest under it.
	const repo = process.env["GITHUB_REPOSITORY"]?.split("/")[1] ?? path.basename(__root);
	const pagePaths = new Map(allWorkspaces.filter((workspace) => isPublishable(workspace) && hasPage(path.join(__root, workspace))).map((workspace) => [
		workspace,
		pagePath(workspace, repo)
	]));

	// The components' pages, and the one to look through them on, are there already: the build made them.
	const componentPages = new Set(hasPage(path.join(__root, COMPONENTS))
		? componentsIn(path.join(__root, COMPONENTS)).map((name) => COMPONENTS + "/" + name)
		: []);

	for (const [workspace, page] of pagePaths) {
		const other = [...pagePaths].find(([candidate, at]) => candidate !== workspace && at === page);

		if (other !== undefined) {
			console.error(`❌ ${workspace} and ${other[0]} both publish their page at /${page}`);
			process.exitCode = 1;
		}
	}

	// A release's page: what its tarball ships, for a package that ships a site, else its page archive; undefined for a
	// release from before it carried one.
	async function releasedPage(tag: string, base: string, tarball: string | undefined, tmp: string) {
		if (tarball !== undefined) {
			const shipped = await unpackFiles(await fs.readFile(tarball, { "encoding": null }), "package/");

			delete shipped["package.json"];

			return shipped;
		}

		const archive = path.join(tmp, "latest-page.tgz");
		const downloaded = await gh([
			"release",
			"download",
			tag,
			"--pattern",
			`${base}-page.*.tgz`,
			"--output",
			archive,
			"--clobber"
		]).then(() => true, () => false);

		return downloaded
			? unpackFiles(await fs.readFile(archive, { "encoding": null }))
			: undefined;
	}

	const pending: Promise<void>[] = [];
	const indexEntries: IndexEntry[] = [];

// TODO: Parallelize
	for (const workspace of workspaces) {
		if (!fs.existsSync(path.join(workspace, "package.json"))) {
			// eslint-disable-next-line no-continue -- A workspace that won't publish leaves the long per-workspace body here.
			continue;
		}

		const packageJson = JSON.parse(await fs.readFile(path.join(workspace, "package.json")));

		if (packageJson["private"] === true) {
			// eslint-disable-next-line no-continue -- A workspace that won't publish leaves the long per-workspace body here.
			continue;   // never publish private packages (the monorepo root, example/fixture packages, …)
		}

		// A package that names a Custom Elements Manifest is a component, for a page anywhere: it's bundled, everything it
		// imports but its declared peers in one file — so it can import unpublished siblings by name in the repository,
		// where they're its dependencies, and still install alone. A sibling that's a component too is the exception: it's
		// published on its own, so it stays a dependency, on its tarball, and a page that has both has one of it.
		const isComponent = typeof packageJson["customElements"] === "string" && !Array.isArray(packageJson["files"]);
		const components = isComponent
			? Object.entries<string>(packageJson["dependencies"] ?? {}).filter(([, spec]) => spec.startsWith("file:") && typeof JSON.parse(fs.readFileSync(path.join(workspace, spec.slice("file:".length), "package.json")))["customElements"] === "string").map(([name]) => name)
			: [];
		const peers = isComponent
			? (specifier: string) => specifier.startsWith("node:") || builtinModules.includes(specifier) || packageJson["peerDependencies"]?.[packageName(specifier)] !== undefined || components.includes(packageName(specifier))
			: undefined;

	// In CI only the release workspaces publish — each onto its own GitHub release series (see release.ts).
		if (isCI && !releasePatterns.some((pattern) => pattern.test(workspace))) {
			// eslint-disable-next-line no-continue -- A workspace that won't publish leaves the long per-workspace body here.
			continue;
		}

	// One span per published workspace: times its build/version/tar work and nests the steps below.
		using span = log.span("util.scripts.publish.publish", { "workspace": workspace });

	// Directories of workspaces nested UNDER this one — excluded from the source build so a parent
	// (especially the repo root `.`) never ships a nested package's files. Absolute, for the .mjs/.cjs
	// glob; relative form derived inline for the .ts glob.
		const nestedDirs = allWorkspaces.filter((dir) => (workspace === "."
			? dir !== "."
			: dir !== workspace && dir.startsWith(workspace + "/")));
		const nestedAbs = nestedDirs.map((dir) => path.join(__root, dir));
		const isNested = (entry: string) => nestedDirs.some((dir) => entry.startsWith(dir + "/")) || nestedAbs.some((dir) => entry.startsWith(dir + path.sep));

	// A package that declares `files` (e.g. the monaco-vscode-api bundle) ships its own pre-built
	// output — `build()` above already produced it. So does one whose `publishConfig.directory` names a built folder
	// (npm's and pnpm's field: pack that folder instead): it ships the folder whole — a built site (the editor's, its
	// workbench app → docs/), less the tarballs this run writes beside it. Everything else is built from source here.
		const directory = packageJson["publishConfig"]?.["directory"] as string | undefined;
		const preBuilt = Array.isArray(packageJson["files"]) || typeof directory === "string";

	// Runnable CLIs get a shebang (Node strips it on import, so they stay importable too) and a bin entry.
	// Two sources: anything under scripts/ (convention → bin `${pkg}-${name}`), and any path a package
	// explicitly declares in its own `bin` field (preserved as-is — e.g. silo's root `cli.js`).
		const declaredBin = packageJson["bin"];
		const binTargets = new Set((typeof declaredBin === "string"
			? [declaredBin]
			// eslint-disable-next-line ts/no-base-to-string -- A bin target is a string in any valid package.json, and String keeps a malformed one from throwing here.
			: Object.values(declaredBin ?? {})).map((target) => String(target).replace(/^\.\//u, "")));
		const isBin = (fileName: string) => /^scripts\/[^/]+\.js$/u.test(fileName) || binTargets.has(fileName);

		let files: Record<string, Buffer>;
		// An `exports` entry is built under its specifier's name (`.` → `index.js`) from wherever its source is
		// (`src/index.ts`), whose declaration is keyed by the source (`src/index.d.ts`): entry name → that key.
		const entryDeclarations = new Map<string, string>();

		if (typeof directory === "string") {
			// The built site less what this run puts beside it: tarballs, the other packages' pages, its own prerelease.
			const site = path.resolve(__root, workspace, directory) === distDirectory;
			const beside = (key: string) => key.endsWith(".tgz") || (site && (key.startsWith("prerelease/") || [
				...pagePaths.values(),
				...(componentPages.size > 0
					? [COMPONENTS]
					: [])
			].some((page) => page !== "" && key.startsWith(page + "/"))));

			files = Object.fromEntries(Object.entries(await collectFiles(path.join(__root, workspace, directory).replace(/\\/gu, "/"))).filter(([key]) => !beside(key)));
		} else if (preBuilt) {
			files = await collectFiles(path.join(__root, workspace).replace(/\\/gu, "/"), packageJson["files"]);
		} else {
			const rawExports = packageJson["exports"];
			let entryPoints: string[] | Record<string, string>;

			if (rawExports === undefined) {
				entryPoints = (await find(workspace).name("*.ts").prune((dir) => dir.includes("node_modules") || isNested(dir + "/") || isHidden(dir)).exec()).map((entry) => path.join(__root, entry).replace(/\\/gu, "/"));
			} else {
			// `exports` maps import specifiers (".", "./typed") to targets, and those specifiers are NOT valid
			// Rollup entry names — a "./typed" key becomes an illegal "./typed.js" output. Re-key each by a clean
			// entry name (the specifier's basename; "." → "index") pointing at the target's source file (resolving
			// the conditional { types, default, … } form). The exports rewrite below turns the emitted
			// "index.js"/"typed.js" back into "." / "./typed".
				const specifiers = typeof rawExports === "string"
					? { ".": rawExports }
					: rawExports as Record<string, unknown>;

				entryPoints = Object.fromEntries(Object.entries(specifiers).map(([specifier, target]) => {
					const conditional = target as { "default"?: string; "import"?: string; "require"?: string; "types"?: string };
					const file = typeof target === "string"
						? target
						: (conditional.default ?? conditional.import ?? conditional.require ?? conditional.types);
					const name = specifier === "."
						? "index"
						: specifier.replace(/^\.\//u, "");

					entryDeclarations.set(name, path.normalize(file).replace(/\\/gu, "/").replace(/^\.\//u, "").replace(/\.[^./]+$/u, ".d.ts"));

					return [
						name,
						path.join(__root, workspace, file).replace(/\\/gu, "/")
					];
				}));
			}

		// Nothing to transpile and nothing pre-built: say so, instead of rolldown's opaque "must supply options.input".
			if ((Array.isArray(entryPoints)
				? entryPoints.length
				: Object.keys(entryPoints).length) === 0) {
				console.error(`❌ build failed for ${workspace}: no entry points (no \`exports\`, no .ts sources, no \`files\`) — mark it private or declare what it ships`);
				buildFailures.push(workspace);
				// eslint-disable-next-line no-continue -- A failed build is recorded, and the other workspaces still build.
				continue;
			}

			let result;

			try {
				result = await vite.build({
					"mode": "production",
					...peers === undefined
						? {}
						: {
								"ssr": { "noExternal": true }
							},
					"root": path.join(__root, workspace).replace(/\\/gu, "/"),
					"define": {
						"process.env": "process.env"
					},
					"build": {
						"ssr": true,
						"target": "esnext",
						"rolldownOptions": {
							"input": entryPoints,
							"external": (id) => !id.startsWith(".") && !path.isAbsolute(id) && (peers === undefined || peers(id)),
							"preserveEntrySignatures": "strict",
							"output": {
								...peers === undefined
									? {
											"preserveModules": true,
											"preserveModulesRoot": path.join(__root, workspace).replace(/\\/gu, "/")
										}
									: {},
								"entryFileNames": "[name].js"
							}
						},
						"minify": false,
						"modulePreload": { "polyfill": false },
						"write": false
					}
				});
			} catch (error) {
			// Don't swallow a build failure silently — that ships a stale tarball while CI stays green.
			// Record it, keep going so other packages still build, then exit non-zero at the end.
				console.error(`❌ build failed for ${workspace}:`, error);
				buildFailures.push(workspace);
				// eslint-disable-next-line no-continue -- A failed build is recorded, and the other workspaces still build.
				continue;
			}

			const { output } = Array.isArray(result)
				? result[0]
				: result;

			files = Object.fromEntries(output
				.filter(({ type }) => type === "chunk")
				.map(({ fileName, code }) => [
					fileName,
					Buffer.from(isBin(fileName)
						? "#!/usr/bin/env node\n" + code
						: code)
				]));

		// vite only built the .ts entries; also ship hand-written .mjs/.cjs source verbatim — files node
		// loads directly at runtime (silo's `node --import` preload + the broker it injects, the
		// cooldown installer), which genuinely can't be .ts. Keyed workspace-relative.
			await find(path.join(__root, workspace)).name("*.{mjs,cjs}").prune((dir) => dir.includes("node_modules") || isNested(dir + path.sep) || isHidden(dir)).exec(async (absolute) => {
				files[path.relative(path.join(__root, workspace), absolute).replace(/\\/gu, "/")] = await fs.readFile(absolute, { "encoding": null });
			}, { "concurrency": 16 });

		// Ship `.d.ts` for the transpiled sources — the esbuild/vite output above carries no types. A sibling's
		// (outside the workspace) only where the build shipped its module: an alias import stays external.
			const declarations = await emitDeclarations(workspace, nestedDirs, peers);

			Object.assign(files, declarations.inside);

			for (const [key, content] of Object.entries(declarations.outside)) {
				if (files[key.replace(/\.d\.ts$/u, ".js")] !== undefined) {
					files[key] = content;
				}
			}

		// …and one a shipped declaration imports, transitively: a type-only import leaves no module in the build.
			const imported = (key: string) => [
				...files[key].toString().matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.\.?\/[^"']*)["']/gu)
			].map((match) => path.posix.join(path.posix.dirname(key), match[1]).replace(/\.js$/u, "") + ".d.ts");

			for (let found = Object.keys(files).filter((key) => key.endsWith(".d.ts")); found.length > 0;) {
				found = [
					...new Set(found.flatMap(imported))
				].filter((key) => files[key] === undefined && declarations.outside[key] !== undefined);

				for (const key of found) {
					files[key] = declarations.outside[key];
				}
			}
		}

		// A Custom Elements Manifest the package names (`customElements`, the field tools find it by) ships beside its
		// code: it's no module, so a source package's build wouldn't otherwise carry it.
		const elementsManifest = packageJson["customElements"];

		if (typeof elementsManifest === "string" && typeof directory !== "string") {
			const key = path.posix.normalize(elementsManifest.replace(/\\/gu, "/"));

			files[key] = await fs.readFile(path.join(__root, workspace, key), { "encoding": null });
		}

		const binFiles = Object.keys(files).filter(isBin);

	// The published manifest's base: package.json minus its `scripts` (a shipped `preinstall`/`postinstall`
	// would otherwise run on the consumer's install, referencing files that aren't shipped). Declared here —
	// before the optional-peer derivation reads its already-declared peers — not down at buildPackageJson,
	// where it sat before and TDZ-crashed that earlier read.
		const { "scripts": _scripts, ...publishable } = packageJson;

		for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
			publishable[field] = tarballDependencies(publishable[field], workspace, owner, repo);
		}

	// Optional peers, DERIVED from the `@external` annotations in the emitted code (util/vite/external.ts): every
	// bare specifier they name — not a builtin, not this package's own subpath — that isn't already a required
	// peer becomes an optional one (`peerDependencies` + `peerDependenciesMeta.<name>.optional`). That
	// metadata is what a consumer's Vite dev optimizer reads to stub the dep when it's absent; npm never
	// installs an optional peer, so nothing is added to the consumer — and nothing is hand-maintained here.
		const selfName = scopeName(packageJson["name"]);
		const optionalPeers = [
			...new Set(Object.entries(files)
				.filter(([key]) => /\.[cm]?js$/u.test(key))
				.flatMap(([, code]) => [
					...externalSpecifiers(code.toString())
				])
				.filter((id) => /^[\w@]/u.test(id) && !id.startsWith("node:") && !builtinModules.includes(id) && id !== selfName && !id.startsWith(selfName + "/"))
				.map(packageName))
		]
			.filter((name) => publishable["peerDependencies"]?.[name] === undefined && !components.includes(name))
			.sort();

	// Drop `scripts` from the published archive — they're build/dev tooling, and a lifecycle
		// A built folder's manifest is the folder's: what it is, not the workspace's sources (their exports, their
		// dependencies) — a site's tarball installs nothing.
		// eslint-disable-next-line no-nested-ternary -- The manifest is one expression per kind of package, and pulling it apart would scatter it.
		const buildPackageJson = (version) => JSON.stringify(typeof directory === "string"
			? {
					"name": scopeName(packageJson["name"]),
					...packageJson["description"] === undefined
						? {}
						: { "description": packageJson["description"] },
					"version": version
				}
			: preBuilt
				? {
						...publishable,
						"name": scopeName(packageJson["name"]),
						"version": version
					}
				: {
						...publishable,
						"name": scopeName(packageJson["name"]),
						...peers === undefined
							? {}
							: {
									"dependencies": components.length > 0
										? Object.fromEntries(components.map((name) => [name, publishable["dependencies"][name]]))
										: undefined
								},
						"exports": Object.fromEntries(Object.keys(files).filter((key) => key !== "package.json" && !key.endsWith(".d.ts")).flatMap((key) => {
				// Data (a manifest) is exported at its own path, as tools and imports name it.
							if (!/\.[cm]?js$/u.test(key)) {
								return [
									["./" + key, "./" + key]
								];
							}

			// Pair each entry with its emitted declaration (if any) so TypeScript consumers get types — its sibling, or
			// for an `exports` entry built under another name, its source's; hand-written .mjs/.cjs have no .d.ts and
			// stay a bare target string.
							const sibling = key.replace(/\.[^.]+$/u, ".d.ts");
							const dtsKey = files[sibling] !== undefined
								? sibling
								: entryDeclarations.get(key.replace(/\.[^./]+$/u, ""));
							const target = dtsKey !== undefined && files[dtsKey] !== undefined
								? { "types": "./" + dtsKey, "default": "./" + key }
								: "./" + key;
							const directory = path.dirname(key).replace(/\\/gu, "/");
							const baseName = path.basename(key, path.extname(key));

			// An `index` module is addressed by its directory (root index becomes the `.` main entry);
			// everything else by its own path-without-extension.
							const entry: [string, unknown] = baseName === "index"
								? [
										directory === "."
											? "."
											: "./" + directory,
										target
									]
								: ["./" + path.join(directory, baseName).replace(/\\/gu, "/"), target];

			// A hand-written .mjs/.cjs is imported WITH its extension from the package's own transpiled
			// sources (TypeScript can't resolve `./decide` to `decide.mjs`), so export that literal key too —
			// without it the package can't load itself (`mcp/tool.js` → `silo/enforce/decide.mjs`).
							return /\.(?:mjs|cjs)$/u.test(key)
								? [
										entry,
										["./" + key, "./" + key]
									]
								: [entry];
						})),
						"files": Object.keys(files).filter((key) => key !== "package.json"),
						...(optionalPeers.length > 0
							? {
									"peerDependencies": {
										...publishable["peerDependencies"],
										...Object.fromEntries(optionalPeers.map((name) => [name, "*"]))
									},
									"peerDependenciesMeta": {
										...publishable["peerDependenciesMeta"],
										...Object.fromEntries(optionalPeers.map((name) => [
											name,
											{ "optional": true }
										]))
									}
								}
							: {}),
		// bin: preserve a package's own `bin` (e.g. silo's root `cli.js` → `silo`), else derive
		// from scripts/* as `${pkg}-${name}` (e.g. util-build). The CLI name is kebab-cased so a
		// camelCase source file still yields a hyphenated binary (buildStatic.js → util-build-static),
		// keeping module identifiers camel while shell binaries read naturally. Targets are "./"-normalized.
						// eslint-disable-next-line no-nested-ternary -- Its three cases sit inside the manifest's one expression.
						...(declaredBin
							? {
									"bin": typeof declaredBin === "string"
										? "./" + declaredBin.replace(/^\.\//u, "")
										// eslint-disable-next-line ts/no-base-to-string -- A bin target is a string in any valid package.json, and String keeps a malformed one from throwing here.
										: Object.fromEntries(Object.entries(declaredBin).map(([name, target]) => [name, "./" + String(target).replace(/^\.\//u, "")]))
								}
							: binFiles.length > 0
								? {
										"bin": Object.fromEntries(binFiles.map((key) => [`${packageJson["name"]}-${pascalCaseToKebabCase(path.basename(key, ".js"))}`, "./" + key]))
									}
								: {}),
						"version": version
					}, undefined, 2);

	// CI: the release this build belongs to — its draft (the next version) or a promote (package.json bumped).
		const release = isCI
			? await decide({ "workspace": workspace, "root": __root })
			: undefined;
		const version = release?.version ?? packageJson["version"] ?? "0.0.0";

		// Its page: the site it ships, for a package that ships one, else what Vite builds from it.
		const site = path.join(distDirectory, pagePaths.get(workspace) ?? "");
		let page: Record<string, Buffer> | undefined;

		if (pagePaths.has(workspace)) {
			try {
				page = typeof directory === "string"
					? { ...files }
					: componentPages.has(workspace)
						? await collectFiles(site)
						: await buildPage(path.join(__root, workspace), span);
			} catch (error) {
				console.error(`❌ page build failed for ${workspace}:`, error);
				buildFailures.push(workspace);
				// eslint-disable-next-line no-continue -- A failed build is recorded, and the other workspaces still build.
				continue;
			}
		}

		const inPlace = componentPages.has(workspace) || (typeof directory === "string" && path.resolve(__root, workspace, directory) === path.resolve(site));

		files["package.json"] = Buffer.from(buildPackageJson(version));

		if (release !== undefined) {
			span.info("Release", { "release": release.tag, "mode": release.mode });
		}

		const outputDirectory = path.join(distDirectory, path.dirname(workspace));

		await fs.mkdir(outputDirectory, { "recursive": true });

	// Two Pages channels in CI, like a repo's `/` vs `/prerelease/`: `@prerelease` is this run's build from main
	// (at the draft's version), `@latest` the newest PUBLISHED release's tarball — until the first release, main.
	// Locally there are no channels: the tarball is written at its own version.
		const channel = (name: string): string => path.join(outputDirectory, path.basename(workspace) + "@" + name + ".tgz");
		const tarPath = channel(release === undefined
			? version
			: "prerelease");
		const base = String(packageJson["name"]).split("/").at(-1);

		span.info("Writing tar", { "path": tarPath });

		// Reproducible bytes (sorted entries, a fixed mtime — npm's own), so an unchanged package re-packs to the
		// SAME tarball and the release's content-aware asset sync leaves it (and its date stamp) alone.
		await fs.writeFile(tarPath, await packFiles(files, "package/"));

		// Locally there are no channels: the page is written at its path.
		if (release === undefined && page !== undefined && !inPlace) {
			await writeFiles(site, page);
		}

		pending.push((async function() {
			// Every run, the tarball rides its release (canonical `<name>.tgz` on the draft — re-uploaded only when
			// its bytes change — and date-stamped on a promote, which is published last), then `@latest` is staged.
			// A failure fails the run via exitCode (like a build failure) rather than stranding the other packages.
			if (release !== undefined) {
				const released = release.mode === "promote"
					? release.tag
					: latestPublished(release);
				const tmp = await fs.mkdtemp(path.join(fs.tmpdir(), "util-publish-"));

				try {
					// A page rides the release too: the tarball, for a site the package ships, else an archive of its own.
					const pageArchive = page !== undefined && typeof directory !== "string"
						? path.join(tmp, base + "-page.tgz")
						: undefined;

					if (pageArchive !== undefined) {
						await fs.writeFile(pageArchive, await packFiles(page));
					}

					await syncRelease(release, [
						{ "built": tarPath, "base": base, "ext": "tgz" },
						...pageArchive === undefined
							? []
							: [
									{ "built": pageArchive, "base": base + "-page", "ext": "tgz" }
								]
					]);

					const current = released === undefined || released === release.tag;

					if (current) {
						await fs.copyFile(tarPath, channel("latest"));
					} else {
						await gh([
							"release",
							"download",
							released,
							"--pattern",
							`${base}.*.tgz`,
							"--output",
							channel("latest"),
							"--clobber"
						]);
					}

					span.info("Staged latest", { "release": released ?? "none (main)" });

					// Two channels for the page, as for the tarball: this run's at `prerelease/`, the newest published release's
					// at its path, until the first release that carries one: then main's.
					if (page !== undefined) {
						const latest = current
							? page
							: await releasedPage(released, base, typeof directory === "string"
									? channel("latest")
									: undefined, tmp);

						await stagePage(site, page, latest ?? page, inPlace);

						span.info("Staged page", {
							"path": "/" + pagePaths.get(workspace),
							"release": current ? "this run" : released
						});
					}
				} catch (error) {
					console.error(`❌ ${workspace}: syncing release ${release.tag} failed: ${String(error)}`);
					process.exitCode = 1;
				} finally {
					await fs.rm(tmp, { "recursive": true, "force": true });
				}

				indexEntries.push({
					"workspace": workspace,
					"name": scopeName(packageJson["name"]),
					"description": packageJson["description"],
					"decision": release,
					"released": released
				});
			}

			// Also publish a released version to the npm registry when a publishing token is present (so
			// `npx @owner/pkg` works). The GitHub-Pages tarballs above are the default channel; npm is additive and
			// opt-in via the token. Auth is passed through the env so no .npmrc is required; the tarball's own
			// publishConfig (access, provenance) is honored.
			if (npmToken !== "" && release?.mode === "promote") {
				// exec auto-shells `npm` (a .cmd shim) on Windows — the site that previously lacked shell:true.
				await exec("npm", [
					"publish",
					tarPath,
					"--access",
					"public"
				], {
					"stdio": "inherit",
					"env": { ...process.env, "npm_config_//registry.npmjs.org/:_authToken": npmToken }
				});
			}
		})());
	}

	await Promise.all(pending);

// A Pages site with no page of its own (a package-only repo like lib) gets a generated index of its packages.
	const indexPath = path.join(distDirectory, "index.html");

	if (isCI && indexEntries.length > 0 && !fs.existsSync(indexPath)) {
		await fs.writeFile(indexPath, indexPage(owner, process.env["GITHUB_REPOSITORY"].split("/")[1], indexEntries));
		console.log(`Generated ${path.relative(__root, indexPath)}`);
	}

// Any build failure fails the run — but via `exitCode`, NOT `process.exit()`, so every successful package
// still ships before the run exits non-zero.
	if (buildFailures.length > 0) {
		console.error(`❌ ${buildFailures.length} package(s) failed to build: ${buildFailures.join(", ")}`);
		process.exitCode = 1;
	}
}
