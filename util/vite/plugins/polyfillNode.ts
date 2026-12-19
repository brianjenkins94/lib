import type { Plugin as RolldownPlugin } from "rolldown";
import type { PluginOption } from "vite";
import { builtinModules } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { externalSpecifiers } from "@brianjenkins94/util/vite/external";
import { inlineTests, withoutInlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";

// Node's built-ins for a browser bundle (the editor's F-141, one stdlib for the browser): util/node's module of the
// built-in's name, each of which says why it's the best, and otherwise Node's names, each throwing when it's called. The
// globals code written for Node reads unimported (process, Buffer, global, setImmediate) are util/node's too, imported as
// their built-ins are, so a bundle has one of each. A port's packages are util's peers: a build that lists a built-in
// installs what its port imports. A port's inline tests are left out, as a bundle's are, top-level await and all.

/** A built-in's name, without `node:` and its subpath (`node:fs/promises` → `fs`). */
const base = (id: string): string => id.replace(/^node:/u, "").split("/")[0];

const UTIL = url.fileURLToPath(import.meta.url);

// (util/node's modules, by their files: .ts here, .js published)
const PORTS = new Set(fs.readdirSync(path.join(path.dirname(UTIL), "..", "..", "node")).map((file) => file.replace(/\.[jt]s$/u, "")).filter((name) => builtinModules.includes(name)));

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

// The module built-in `id` is, where it's listed or a global comes from it: util/node's, else Node's names, throwing.
// Vite's dependency scan answers a package's import as external, and util/node's stays so there.
async function builtinFile(id: string, listed: ReadonlySet<string>, resolve: (id: string, importer: string) => Promise<{ "id": string; "external"?: unknown } | null>): Promise<string | { "id": string; "external": true } | undefined> {
	const name = id.replace(/^node:/u, "");

	if (!(builtinModules.includes(name) || builtinModules.includes(`node:${name}`)) || !(listed.has(base(name)) || INJECTED_FROM.has(name))) {
		return undefined;
	}

	if (!PORTS.has(name)) {
		return `${UNAVAILABLE}${name}`;
	}

	const resolved = await resolve(`@brianjenkins94/util/node/${name}`, UTIL);

	if (resolved === null) {
		throw new Error(`Unable to resolve util/node's ${name}.`);
	}

	return resolved.external !== undefined && resolved.external !== false
		? { "id": resolved.id, "external": true }
		: resolved.id;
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
		inlineTests(),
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
					"include": [...listed].filter((name) => PORTS.has(name)).map((name) => `@brianjenkins94/util/node/${name}`)
				}
			}),
			"resolveId": async function(id: string) {
				return builtinFile(id, listed, async (specifier, from) => this.resolve(specifier, from, { "skipSelf": true }));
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
 * `global` is inlined too, as globalThis, which a build defines it as: node-inspect-extracted's primordials read it.
 */
export function polyfillNodeRolldown(builtins: readonly string[] = builtinModules): RolldownPlugin {
	const listed = new Set(builtins.map(base));
	// A minimal browser `process`, and `global`, inlined (no import edge to churn the optimizer); `var` so each is a
	// harmless no-op in a module that already has one. (util/node/process's stand-in, as a build injects it)
	const SHIMS = {
		"global": "var global = globalThis;\n",
		"process": `var process = globalThis.process ?? { "env": {}, "argv": [], "platform": "", "cwd": () => "/", "nextTick": (fn) => queueMicrotask(fn) };\n`
	};

	return {
		"name": "polyfill-node-rolldown",
		"resolveId": async function(id) {
			return await builtinFile(id, listed, async (specifier, from) => this.resolve(specifier, from, { "skipSelf": true })) ?? null;
		},
		"load": (id) => unavailableModule(id) ?? null,
		"transform": function(source, id) {
			const code = withoutInlineTests(source, id);
			// Inject each only where it's read as a free global — a property read (`process.platform`, `global[name]`), in a
			// module that doesn't declare one of its own. Merely containing the word isn't enough: turndown (via just-bash) has
			// `function process(node)`, and a `var process` on top of that is a redeclaration that fails the whole dependency
			// bundle.
			const shims = Object.entries(SHIMS).filter(([name]) => new RegExp(`(?<![\\w.$])${name}\\s*[.[]`, "u").test(code) && !new RegExp(`\\b(?:function|var|let|const|class)\\s+${name}\\b`, "u").test(code));

			if (shims.length > 0 || code !== source) {
				return { "code": shims.map(([, shim]) => shim).join("") + code, "map": null };
			}

			return null;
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
