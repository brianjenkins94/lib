import type { InlineConfig } from "vite";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { build, mergeConfig } from "vite";
import { defaults } from "./defaults";

export { defaults };

/**
 * Low-level primitive: build one package with `defaults` merged over `overrides`.
 * Published as `@brianjenkins94/util/vite/build` and consumed by sibling repos.
 */
export function buildPackage(root: string, overrides: InlineConfig = {}) {
	return build(mergeConfig(mergeConfig({ "root": root }, defaults), overrides));
}

export interface BuildAppOptions {
	/** Path segment prepended to an app's deploy base, e.g. "games" → base `/games/<name>/`. */
	"baseDir"?: string;
	/** Extra vite config merged into an app build (e.g. a `resolve.alias`). */
	"overrides"?: InlineConfig;
}

/**
 * Per-package build convention. A package opts in by pointing its own `build`
 * script here (`npx tsx ../../util/vite/build.ts`); this builds *that* package
 * (its cwd) with the `defaults` injected.
 *
 * A package with `.html` entries is built as a static app deployed under a
 * `/<baseDir>/<name>/` base to `docs/<name>/`. A package without `.html` (e.g. a
 * library, like the monaco-vscode-api component) is built from its own vite.config
 * plus the injected defaults. `options` lets a consuming repo deviate (e.g. games
 * passes `baseDir: "games"` and a phaser `resolve.alias`).
 */
export async function buildApp(appRoot: string, repoRoot: string, options: BuildAppOptions = {}): Promise<void> {
	const name = path.basename(appRoot);

	// Span the build so its duration is reported; the outcome is a nested line.
	using span = log.span("util.vite.build.build", { "name": name });

	const files = await fs.readdir(appRoot);
	const input = files.filter((file) => file.endsWith(".html")).map((file) => path.resolve(appRoot, file));
	const isApp = input.length > 0;

	if (isApp) {
		const base = "/" + [options.baseDir, name].filter(Boolean).join("/") + "/";

		await buildPackage(appRoot, mergeConfig({
			"base": base,
			"build": {
				"outDir": path.resolve(repoRoot, "docs", name),
				"assetsInlineLimit": 0,
				"rollupOptions": {
					"input": input,
					"output": {
						// Mirror each asset's on-disk location (strip the leading src/)
						// instead of flattening into assets/. Fallback for generated assets.
						"assetFileNames": (asset) => {
							const source = asset.originalFileName;

							return source
								? source.replace(/^src\//u, "")
								: "assets/[name][extname]";
						}
					}
				}
			}
		}, options.overrides ?? {}));
		span.info("built app", { "output": `docs/${name}/` });
	} else if (files.some((file) => /^vite\.config\.[mc]?[jt]s$/u.test(file))) {
		// Library with its own vite.config — build it directly so the file config is
		// authoritative. It inherits `defaults` itself (via mergeConfig) and may override
		// them (e.g. `minify`); buildPackage's inline config would otherwise win and clobber.
		await build({ "root": appRoot, "logLevel": "warn" });

		span.info("built library");
	} else {
		// No `.html` and no vite.config — nothing buildable here (this is also what runs
		// when the file is invoked from a non-package dir, e.g. the repo root).
		span.info("nothing to build");
	}
}

// Run directly → build the package this was invoked from. repoRoot is two
// levels up from this file (util/vite/).
if (isEntry(import.meta)) {
	await buildApp(process.cwd(), path.resolve(import.meta.dirname, "../.."));
}
