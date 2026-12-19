import type { Plugin as EsbuildPlugin } from "esbuild";
import type { Plugin as RolldownPlugin } from "rolldown";
import type { PluginOption } from "vite";
import { builtinModules } from "node:module";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { externalSpecifiers } from "@brianjenkins94/util/vite/external";
import { defineEnv } from "unenv";

/**
 * Node's built-ins for a browser bundle: unenv's (https://github.com/unjs/unenv — what esm.sh and Cloudflare's Node
 * compatibility build on; some ported from Node's own source). Each built-in listed resolves to unenv's module, with its
 * `node:` form and subpaths (`node:util/types`); what can't work in a browser (fs, child_process, …) is there by name
 * and says it isn't implemented when it's called. unenv's modules import each other by Node's names, and those are
 * unenv's own whatever was listed. The globals code written for Node reads unimported — `process`, `Buffer`, `global`,
 * `setImmediate` — are injected from unenv too (a build's; the dep optimizer gets an inline `process`, below).
 */
const { env } = defineEnv({ "nodeCompat": true, "resolve": true });

/** A built-in's name, without `node:` and its subpath (`node:fs/promises` → `fs`). */
const base = (id: string): string => id.replace(/^node:/u, "").split("/")[0];

/** Whether a module is unenv's own (its imports of Node's built-ins are unenv's). */
const isUnenv = (importer: string | undefined): boolean => importer !== undefined && /[\\/]node_modules[\\/]unenv[\\/]/u.test(importer);

/** The file of unenv's module for built-in `id` imported from `importer` — when `id` is one of `builtins` (or the
 *  importer is unenv's) and unenv has it; else undefined. */
function unenvFile(id: string, importer: string | undefined, builtins: ReadonlySet<string>): string | undefined {
	const file = env.alias[id];

	return file !== undefined && (builtins.has(base(id)) || isUnenv(importer))
		? file
		: undefined;
}

// Node's built-ins whose best module isn't unenv's (the editor's F-141, one stdlib for the browser), resolved from util:
// one of util's own ports, or a package its consumer installs beside it, as it installs unenv. One that isn't installed
// is unenv's still.
const BEST: Record<string, string> = {
	// (Node's own assert: unenv's fails without saying what differs, and compares deeply by JSON)
	"assert": "assert",
	// (feross's Buffer, which unenv's is a copy of and nothing newer replaces, with Node's base64url, isUtf8 and isAscii,
	// which unenv's throws on, and Node's other names, as unenv's has them)
	"buffer": "@brianjenkins94/util/node/buffer",
	// (Node 24's own events, ported: npm's events is Node 11's)
	"events": "@brianjenkins94/util/node/events",
	// (Node 24's own posix path, ported: pathe, unenv's, answers 5 of 14 calls differently, path-browserify 3)
	"path": "@brianjenkins94/util/node/path",
	// (npm's, which unenv's is a copy of, and Node's own is a copy of an older one)
	"punycode": "punycode",
	// (Node 24's own querystring, ported: querystring-es3 is from 2014)
	"querystring": "@brianjenkins94/util/node/querystring",
	// (Node 18.19's own streams, the Node.js organization's port: unenv's Readable and Writable are mocks that throw)
	"stream": "readable-stream",
	// (Node's own decoder, from before it moved into C++, the Node.js organization's: unenv's is a stub unless the browser
	// has one)
	"string_decoder": "string_decoder",
	// (Node 24's own url, ported, over the platform's URL: npm's url has 5 of its 14 exports)
	"url": "@brianjenkins94/util/node/url",
	// (Node 24's own zlib, ported onto pako, zlib's own C ported: unenv's has no Deflate or Inflate, browserify-zlib is Node 8's)
	"zlib": "@brianjenkins94/util/node/zlib"
};

// (what a port imports that's installed only where it's wanted, and the major version it's written for: without it, the
// built-in stays unenv's)
const NEEDS: Record<string, [string, number]> = {
	"buffer": ["buffer", 6],
	"zlib": ["pako", 3]
};

// (whether what `name` needs is installed, as `resolve` finds it, in a version it's written for)
async function hasNeeds(name: string, resolve: (id: string) => Promise<{ "id": string } | null>): Promise<boolean> {
	if (NEEDS[name] === undefined) {
		return true;
	}

	const [needed, major] = NEEDS[name];
	const resolved = await resolve(`${needed}/package.json`);

	if (resolved === null) {
		return false;
	}

	const { version } = JSON.parse(await fs.readFile(resolved.id)) as { "version": string };

	return Number.parseInt(version, 10) >= major;
}

const UTIL = url.fileURLToPath(import.meta.url);

/** unenv's globals, as rolldown's `transform.inject` takes them. */
const GLOBALS = env.inject as Record<string, string | [string, string]>;

// The built-in each injected global's module is, by its file: a global is imported from unenv's file itself, so it's the
// same module a built-in's import is only if that file resolves as the built-in does.
const INJECTED_FROM = new Map(Object.values(GLOBALS).filter((global) => Array.isArray(global)).map(function([file]) {
	const name = Object.keys(env.alias).find((key) => key.startsWith("node:") && env.alias[key] === file);

	return [file, name?.replace(/^node:/u, "")];
}));

const INJECTED = {
	"rolldownOptions": {
		"transform": { "inject": GLOBALS }
	}
};

/**
 * Externalize `@external`-annotated dynamic imports (see util/vite/external.ts) that a consuming app may not
 * have installed: installed → let normal resolution bundle it; absent → leave it a harmless unreached runtime
 * import. A BUILD-side plugin: the dev optimizer never consults it, and is covered instead by the optional-peer
 * declaration publish.ts derives from the same annotations. Split out of {@link polyfillNode} so a build using
 * {@link polyfillNodeRolldown} can keep this behavior.
 */
export function externalOptionalDeps(): PluginOption {
	// Specifiers seen with an `@external` annotation, filled by the transform hook below.
	const optional = new Set<string>();

	return {
		"name": "external-optional-deps",
		"enforce": "pre",
		"transform": function(code: string) {
			for (const id of externalSpecifiers(code)) {
				optional.add(id);
			}

			return null;
		},
		"resolveId": async function(id: string, importer: string | undefined) {
			if (!optional.has(id)) {
				return undefined;
			}

			// Installed → let normal resolution bundle it; absent → leave it a runtime import.
			const resolved = await this.resolve(id, importer, { "skipSelf": true });

			return resolved === null
				? { "id": id, "external": true }
				: undefined;
		}
	} as PluginOption;
}

/** Node's built-ins `builtins` (default: all of them) as unenv's, for a Vite build or dev server — and unenv's globals
 *  injected into a build. */
export function polyfillNode(builtins: readonly string[] = builtinModules): PluginOption {
	const listed = new Set(builtins.map(base));

	return [
		externalOptionalDeps(),
		{
			"name": "polyfill-node",
			"enforce": "pre",
			// (a worker is bundled apart, and Vite runs no worker plugin's `config`: its globals are set here too)
			"config": () => ({
				"build": INJECTED,
				"worker": INJECTED,
				// (the dev server serves a module from disk as it is, so a port that imports a CommonJS package, as buffer imports
				// feross's, is pre-bundled, where it's made a module)
				"optimizeDeps": {
					"include": [...listed].map((name) => BEST[name]).filter((best) => best?.startsWith("@brianjenkins94/util/") === true)
				}
			}),
			"resolveId": async function(id: string, importer: string | undefined) {
				const name = INJECTED_FROM.get(id) ?? id.replace(/^node:/u, "");
				const best = BEST[name];

				if (best !== undefined && (listed.has(base(name)) || isUnenv(importer))) {
					const resolved = await this.resolve(best, UTIL, { "skipSelf": true });

					// (what the port needs is looked up where the port is, as its own import will be)
					if (resolved !== null && await hasNeeds(name, async (needed) => this.resolve(needed, resolved.id, { "skipSelf": true }))) {
						return resolved;
					}
				}

				return unenvFile(id, importer, listed);
			}
		} as PluginOption
	];
}

/** A module of unenv's globals, as esbuild's `inject` takes them (a file whose exports are the globals). */
const NODE_GLOBALS = url.fileURLToPath(new URL("./nodeGlobals.ts", import.meta.url));

/**
 * The esbuild counterpart of {@link polyfillNode}, for `optimizeDeps.esbuildOptions.plugins`: Vite's dep optimizer
 * pre-bundled with esbuild (before Vite 8) and BYPASSES the Vite plugin pipeline, so a dependency pulled into it (a
 * client import of fido) never sees `polyfillNode` and its `node:*` imports blow up in the browser. Same resolution;
 * the globals injected from a module of them (nodeGlobals.ts).
 */
export function polyfillNodeEsbuild(builtins: readonly string[] = builtinModules): EsbuildPlugin {
	const listed = new Set(builtins.map(base));
	// esbuild filters run on Go's RE2 (no `u` flag); builtin names are `[a-z_/]` so no escaping needed.
	// eslint-disable-next-line require-unicode-regexp -- esbuild runs this filter on Go's RE2, which has no `u` flag.
	const filter = new RegExp(`^(?:node:)?(?:${builtinModules.join("|")})(?:/.*)?$`);

	return {
		"name": "polyfill-node-esbuild",
		"setup": function(build) {
			// A pre-bundled dep's `import.meta.url` is its .vite/deps chunk URL, not the app's;
			// point it at the page instead (mirrors the render pipeline). Node-path helpers that
			// consume it still guard for a non-file: URL (see util/env.ts). Existing defines win.
			build.initialOptions.define = { "import.meta.url": "location.href", ...build.initialOptions.define };
			// Vite runs these esbuildOptions in BOTH the dep-scan pass (write:false — which marks
			// resolved paths external, and an *injected* file may not be external) and the optimize
			// pass (write:true). Inject only in the optimize pass; during scan it would error out
			// ("injected path cannot be marked as external") and abort dependency discovery.
			if (build.initialOptions.write !== false) {
				build.initialOptions.inject = [
					...build.initialOptions.inject ?? [],
					NODE_GLOBALS
				];
			}

			build.onResolve({ "filter": filter }, (args) => {
				const file = unenvFile(args.path, args.importer, listed);

				return file === undefined
					? undefined
					: { "path": file };
			});
		}
	};
}

/**
 * The Rolldown counterpart of {@link polyfillNodeEsbuild}, for `optimizeDeps.rolldownOptions.plugins`: Vite 8's dep
 * optimizer pre-bundles with ROLLDOWN (it stubs esbuild plugins and throws "Not implemented" the instant one touches the
 * esbuild `build` object), so this gives it the same resolution through `resolveId` — and `process`, read as a free
 * global at module load by node-leaning deps (fido → `process.platform`), as a minimal INLINE shim.
 *
 * The `process` shim is inlined deliberately: `optimizeDeps.rolldownOptions.inject` is rejected by Vite ("Invalid key:
 * Expected never"), and injecting it by IMPORTING a module adds a dep edge that churns Vite's optimizer into a 504-loop.
 * Only `process` is covered — the only free global these deps read.
 */
export function polyfillNodeRolldown(builtins: readonly string[] = builtinModules): RolldownPlugin {
	const listed = new Set(builtins.map(base));
	// A minimal browser `process`, inlined (no import edge to churn the optimizer); `var` so it's a
	// harmless no-op in a module that already has one.
	const PROCESS_SHIM = `var process = globalThis.process ?? { "env": {}, "argv": [], "platform": "browser", "version": "", "versions": {}, "cwd": () => "/", "nextTick": (fn) => queueMicrotask(fn) };\n`;

	return {
		"name": "polyfill-node-rolldown",
		"resolveId": (id, importer) => unenvFile(id, importer, listed) ?? null,
		"transform": function(code, id) {
			// Skip unenv's own; inject only where `process` is read as a free global — a property read (`process.platform`,
			// `process["env"]`), in a module that doesn't declare a `process` of its own. Merely containing the word isn't
			// enough: turndown (via just-bash) has `function process(node)`, and a `var process` on top of that is a
			// redeclaration that fails the whole dependency bundle.
			if (isUnenv(id) || !(/(?<![\w.$])process\s*[.[]/u).test(code) || (/\b(?:function|var|let|const|class)\s+process\b/u).test(code)) {
				return null;
			}

			return { "code": PROCESS_SHIM + code, "map": null };
		}
	};
}
