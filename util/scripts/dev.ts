import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { serve } from "@brianjenkins94/util/vite/dev";
import { COMPONENTS, hasComponentPage } from "@brianjenkins94/util/vite/plugins/componentPages";

/**
 * The `util-dev` bin. Run from a package directory (`"dev": "util-dev"`) to serve
 * that package (its cwd) with the shared Vite dev server — on `--port <n>` or `$PORT`, else 5173 (which an editor's
 * own dev server may hold). A package that needs more imports `serve` from `@brianjenkins94/util/vite/dev` and
 * composes its own dev script — see games/war2/scripts/dev.ts (PeerJS broker + debug server).
 */
export function devPort(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): number {
	const flag = argv.findIndex((argument) => argument === "--port" || argument.startsWith("--port="));
	let value = env["PORT"];

	if (flag !== -1) {
		value = argv[flag].includes("=")
			? argv[flag].slice("--port=".length)
			: argv[flag + 1];
	}

	const port = Number(value);

	return Number.isInteger(port) && port >= 0 && value !== undefined && value !== ""
		? port
		: 5173;
}

// What to serve from a folder, and its page there. A repository's components are served from its root, wherever in them it's
// run, so each page is at the address it's published at.
export function devTarget(cwd: string): { "root": string; "page": string } {
	const hasPage = fs.existsSync(path.join(cwd, "index.html")) || hasComponentPage(cwd);
	const folder = [cwd, path.dirname(cwd)].find((candidate) => path.basename(candidate) === COMPONENTS);

	if (folder !== undefined && hasPage) {
		const root = path.dirname(folder);

		return { "root": root, "page": path.relative(root, cwd).replaceAll("\\", "/") + "/index.html" };
	}

	return {
		"root": cwd,
		"page": !hasPage && hasComponentPage(path.join(cwd, COMPONENTS))
			? COMPONENTS + "/index.html"
			: ""
	};
}

if (isEntry(import.meta)) {
	const { root, page } = devTarget(process.cwd());

	await serve(root, devPort(), { "page": page });
}
