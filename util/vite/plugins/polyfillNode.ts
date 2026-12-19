import type { Plugin as RolldownPlugin } from "rolldown";
import type { PluginOption } from "vite";
import { builtinModules } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { externalSpecifiers } from "@brianjenkins94/util/vite/external";

// Node's built-ins for a browser bundle, each the best module for it (the editor's F-141, one stdlib for the browser):
// one of util's own ports, or a package its consumer installs beside util. One the map has nothing installed for is
// unenv's, where unenv is installed, some of which work over the browser's own (crypto over Web Crypto), and otherwise
// has Node's names, each throwing when it's called. The globals code written for Node reads unimported (process,
// Buffer, global, setImmediate) are the map's too, imported as their built-ins are, so a bundle has one of each.

/** A built-in's name, without `node:` and its subpath (`node:fs/promises` → `fs`). */
const base = (id: string): string => id.replace(/^node:/u, "").split("/")[0];

/** Whether a module is unenv's own (its imports of Node's built-ins are unenv's). */
const isUnenv = (importer: string | undefined): boolean => importer !== undefined && /[\\/]node_modules[\\/]unenv[\\/]/u.test(importer);

// (unenv's file for each built-in, where unenv is installed)
let unenvAliases: Promise<Record<string, string>> | undefined;

async function unenvAlias(): Promise<Record<string, string>> {
	unenvAliases ??= import("unenv").then(({ defineEnv }) => defineEnv({ "nodeCompat": true, "resolve": true }).env.alias, () => ({}));

	return unenvAliases;
}

const BEST: Record<string, string> = {
	// (Node's own assert: unenv's fails without saying what differs, and compares deeply by JSON)
	"assert": "assert",
	// (feross's Buffer, which unenv's is a copy of and nothing newer replaces, with Node's base64url, isUtf8 and isAscii,
	// which unenv's throws on, and Node's other names, as unenv's has them)
	"buffer": "@brianjenkins94/util/node/buffer",
	// (Web Crypto, with @noble's hashes and curves where Node's call is synchronous, which Web Crypto can't be)
	"crypto": "@brianjenkins94/util/node/crypto",
	// (a channel by name, as a package that reports through one takes it when it loads)
	"diagnostics_channel": "@brianjenkins94/util/node/diagnostics_channel",
	// (Node 24's own events, ported: npm's events is Node 11's)
	"events": "@brianjenkins94/util/node/events",
	// (the page's cores, and made-up names where a page has no machine to describe)
	"os": "@brianjenkins94/util/node/os",
	// (Node 24's own posix path, ported: pathe, unenv's, answers 5 of 14 calls differently, path-browserify 3)
	"path": "@brianjenkins94/util/node/path",
	// (a stand-in with what bundled code reads of a process without checking it's there, env, nextTick, cwd and the like)
	"process": "@brianjenkins94/util/node/process",
	// (Node 24's own querystring, ported: querystring-es3 is from 2014)
	"querystring": "@brianjenkins94/util/node/querystring",
	// (Node 18.19's own streams, the Node.js organization's port: unenv's Readable and Writable are mocks that throw)
	"stream": "readable-stream",
	// (Node's own decoder, from before it moved into C++, the Node.js organization's: unenv's is a stub unless the browser
	// has one)
	"string_decoder": "string_decoder",
	// (the browser's own, with setImmediate a message posted to itself, which a browser doesn't hold back as it does a
	// nested timer of 0)
	"timers": "@brianjenkins94/util/node/timers",
	// (nothing in a page is a terminal)
	"tty": "@brianjenkins94/util/node/tty",
	// (Node 24's own url, ported, over the platform's URL: npm's url has 5 of its 14 exports)
	"url": "@brianjenkins94/util/node/url",
	// (Node's own inspect, format and parseArgs, each published apart: npm's util has 9 of Node 24's 35 exports, unenv's 15)
	"util": "@brianjenkins94/util/node/util",
	// (code run in the page's own realm, a new context's names given to a function around it)
	"vm": "@brianjenkins94/util/node/vm",
	// (Node 24's own zlib, ported onto pako, zlib's own C ported: unenv's has no Deflate or Inflate, browserify-zlib is Node 8's)
	"zlib": "@brianjenkins94/util/node/zlib"
};

// (what a module of util/node's imports that's installed only where it's wanted, and the major version it's written for:
// without each, the built-in is unenv's, or throws)
const NEEDS: Record<string, [string, number][]> = {
	"buffer": [
		["buffer", 6]
	],
	"crypto": [
		["@noble/curves", 2],
		["@noble/hashes", 2]
	],
	"util": [
		["node-inspect-extracted", 3],
		["@pkgjs/parseargs", 0]
	],
	"zlib": [
		["pako", 3]
	]
};

// (whether what `name` needs is installed where `file`'s import of it finds it, in a version it's written for: found as
// Node finds it, since Vite's dependency scan answers a package's import as external, with no file)
async function hasNeeds(name: string, file: string): Promise<boolean> {
	for (const [needed, major] of NEEDS[name] ?? []) {
		const manifest = fs.closest(path.dirname(file), path.join("node_modules", needed, "package.json"));

		if (manifest === undefined) {
			return false;
		}

		const { version } = JSON.parse(await fs.readFile(manifest)) as { "version": string };

		if (Number.parseInt(version, 10) < major) {
			return false;
		}
	}

	return true;
}

const UTIL = url.fileURLToPath(import.meta.url);

// (each global from its built-in, as an import of it is: rolldown's `transform.inject`)
const GLOBALS: Record<string, string | [string, string]> = {
	"Buffer": ["node:buffer", "Buffer"],
	"clearImmediate": ["node:timers", "clearImmediate"],
	"process": "node:process",
	"setImmediate": ["node:timers", "setImmediate"]
};

// (a global's built-in is there whether or not it's listed)
const INJECTED_FROM = new Set(["buffer", "process", "timers"]);

const UNAVAILABLE = "\0node-unavailable:";

// The module built-in `id` is from `importer`, where it's listed, or the importer is unenv's, or a global comes from it:
// its best, where that's installed with what it needs, else unenv's, else Node's names, throwing. Vite's dependency scan
// answers a package's import as external, and its best stays so there.
async function builtinFile(id: string, importer: string | undefined, listed: ReadonlySet<string>, resolve: (id: string, importer: string) => Promise<{ "id": string; "external"?: unknown } | null>): Promise<string | { "id": string; "external": true } | undefined> {
	const name = id.replace(/^node:/u, "");

	if (!(builtinModules.includes(name) || builtinModules.includes(`node:${name}`)) || !(listed.has(base(name)) || isUnenv(importer) || INJECTED_FROM.has(name))) {
		return undefined;
	}

	const best = BEST[name];

	if (best !== undefined) {
		const resolved = await resolve(best, UTIL);

		if (resolved?.external !== undefined && resolved.external !== false) {
			return { "id": resolved.id, "external": true };
		}

		if (resolved !== null && await hasNeeds(name, resolved.id)) {
			return resolved.id;
		}
	}

	const alias = await unenvAlias();

	return alias[id] ?? alias[`node:${name}`] ?? `${UNAVAILABLE}${name}`;
}

// A built-in nothing in the browser has: Node's names for it, each a function that says so when it's called, or the
// value Node's is where that's a constant: a primitive, or its constants, as fs.constants. Another object is this
// machine's, as https's globalAgent and module's globalPaths are, or tls's certificates, and isn't copied into a page.
function unavailableModule(id: string): string | undefined {
	if (!id.startsWith(UNAVAILABLE)) {
		return undefined;
	}

	const name = id.slice(UNAVAILABLE.length);
	const node = (process.getBuiltinModule(`node:${name}`) ?? {}) as Record<string, unknown>;
	const names = Object.keys(node).filter((key) => key !== "default");

	function value(key: string): string {
		const constant = node[key] === null || !["object", "function"].includes(typeof node[key]) || key === "constants";
		const data = constant
			? JSON.stringify(node[key])
			: undefined;

		return data ?? `unavailable(${JSON.stringify(`${name}.${key}`)})`;
	}

	return [
		"const unavailable = (name) => function() {",
		"\tthrow new Error(name + \" isn't available in the browser.\");",
		"};",
		...names.map((key, index) => `const value${index} = ${value(key)};`),
		`export { ${names.map((key, index) => `value${index} as ${JSON.stringify(key)}`).join(", ")} };`,
		`export default { ${names.map((key, index) => `${JSON.stringify(key)}: value${index}`).join(", ")} };`
	].join("\n");
}

const INJECTED = {
	"rolldownOptions": {
		"transform": {
			"define": { "global": "globalThis" },
			"inject": GLOBALS
		}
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

/** Node's built-ins `builtins` (default: all of them), for a Vite build or dev server, and their globals injected into a
 *  build. */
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
				return builtinFile(id, importer, listed, async (specifier, from) => this.resolve(specifier, from, { "skipSelf": true }));
			},
			"load": (id: string) => unavailableModule(id)
		} as PluginOption
	];
}

/**
 * The dep optimizer's counterpart of {@link polyfillNode}, for `optimizeDeps.rolldownOptions.plugins`: Vite 8's dep
 * optimizer pre-bundles with ROLLDOWN (it stubs esbuild plugins and throws "Not implemented" the instant one touches the
 * esbuild `build` object), so this gives it the same resolution, the map's first, through `resolveId` — and `process`, read as a free
 * global at module load by node-leaning deps (fido → `process.platform`), as a minimal INLINE shim.
 *
 * The `process` shim is inlined deliberately: `optimizeDeps.rolldownOptions.inject` is rejected by Vite ("Invalid key:
 * Expected never"), and injecting it by IMPORTING a module adds a dep edge that churns Vite's optimizer into a 504-loop.
 * Only `process` is covered — the only free global these deps read.
 */
export function polyfillNodeRolldown(builtins: readonly string[] = builtinModules): RolldownPlugin {
	const listed = new Set(builtins.map(base));
	// A minimal browser `process`, inlined (no import edge to churn the optimizer); `var` so it's a
	// harmless no-op in a module that already has one. (util/node/process's stand-in, as a build injects it)
	const PROCESS_SHIM = `var process = globalThis.process ?? { "env": {}, "argv": [], "platform": "", "cwd": () => "/", "nextTick": (fn) => queueMicrotask(fn) };\n`;

	return {
		"name": "polyfill-node-rolldown",
		"resolveId": async function(id, importer) {
			return await builtinFile(id, importer, listed, async (specifier, from) => this.resolve(specifier, from, { "skipSelf": true })) ?? null;
		},
		"load": (id) => unavailableModule(id) ?? null,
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

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A built-in nothing in the browser has is imported by Node's names, as a bundle links them, and says so when it's
	// called, with its data as Node's is.
	const code = unavailableModule(`${UNAVAILABLE}child_process`);
	const module = await import(`data:text/javascript,${encodeURIComponent(code)}`) as Record<string, unknown>;
	const node = await import("node:child_process");

	assert.deepEqual(Object.keys(module).sort(), Object.keys(node).sort());
	assert.throws(module["execSync"] as () => void, { "message": "child_process.execSync isn't available in the browser." });

	const constants = await import(`data:text/javascript,${encodeURIComponent(unavailableModule(`${UNAVAILABLE}fs`))}`) as { "constants": unknown };

	assert.deepEqual(constants.constants, {
		...(await import("node:fs")).constants
	});

	// What's this machine's isn't copied.
	const https = await import(`data:text/javascript,${encodeURIComponent(unavailableModule(`${UNAVAILABLE}https`))}`) as { "globalAgent": unknown };

	assert.equal(typeof https.globalAgent, "function");

	// Nothing else is generated.
	assert.equal(unavailableModule("node:fs"), undefined);
}
