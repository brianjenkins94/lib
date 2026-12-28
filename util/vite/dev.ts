/**
 * Per-package dev server. `serve(appRoot)` serves a package (its cwd) with Vite in
 * middleware mode (getViteDevServer). Run it via the `util-dev` bin (util/scripts/dev.ts);
 * a package that needs more imports `serve` here and composes its own dev script.
 */

import type { Plugin, ViteDevServer } from "vite";
import http from "node:http";
import * as net from "node:net";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { createServer as createViteServer, mergeConfig } from "vite";

import { defaults } from "./defaults";
import { componentPages } from "./plugins/componentPages";
import { polyfillNodeRolldown } from "./plugins/polyfillNode";

/**
 * Serialize a jsx-async-runtime node to HTML WITHOUT entity-escaping the content of `<style>`/`<script>` —
 * HTML "raw text" elements whose text must stay literal (a `[data-x="y"]` selector would otherwise be
 * corrupted into the undecodable `[data-x=&quot;y&quot;]`). The runtime escapes every text node, so flip its
 * `jsxEscapeHTML` hook off for raw-text subtrees and thread this serializer through everything else.
 */
export async function jsxToHtml(node) {
	const isRawText = node !== null && typeof node === "object" && !("html" in node) && (node.tag === "style" || node.tag === "script");

	// (only here, as a repository that renders no view hasn't it)
	const { jsxToString } = await import("jsx-async-runtime");

	return jsxToString.call(isRawText
		? { "jsxEscapeHTML": false }
		: { "jsxToString": jsxToHtml }, node);
}

/** Close tags jsx-async-runtime emits for HTML void elements — invalid HTML5, so strip them. */
const VOID_CLOSE_TAGS = /<\/(?:meta|link|br|hr|img|input|area|base|col|embed|source|track|wbr)>/gu;

/**
 * The shared Vite dev server (middleware mode, custom appType) — one per PROCESS. This is the base
 * everything else builds on: `util/router` layers route-module invalidation on top, `util/mcp`'s
 * bridge re-enters the entry through it, and `serve` below renders HTML through it.
 *
 * Keyed on `globalThis`, not held in a module variable, because this module can be loaded TWICE in one
 * process: an app that nests a sub-package with its own `node_modules/@brianjenkins94/util` (its root
 * entry bootstraps through the root copy, its sub-package's setup through the nested one) gets two module
 * instances, and a per-module singleton then builds two Vite servers over the same root. Those fight: both
 * bind the HMR port (the second logs "Port 24678 is already in use" and the browser's socket — carrying the
 * second server's token — is refused by the first, so HMR silently dies) and both optimize into the same
 * `.vite/deps`. Every copy sharing the first server created ends that. Held as the creation promise so
 * concurrent first calls share it too.
 */
const SERVER: unique symbol = Symbol.for("@brianjenkins94/util/vite/dev:server");
const shared = globalThis as { [SERVER]?: Promise<ViteDevServer> };

/**
 * The first free TCP port at or after `start` on loopback. In middleware mode Vite runs HMR on its OWN
 * WebSocket server on a fixed port (default 24678); if a stale process holds it — common on Windows, where a
 * killed `node`/`tsx watch` child orphans and keeps the socket — Vite fails to bind and silently drops HMR,
 * so the browser retries the socket forever. Pinning HMR to a known-free port (and telling the client via
 * `clientPort`) sidesteps that whole class of failure.
 */
async function firstFreePort(start: number): Promise<number> {
	for (let port = start; port < start + 100; port++) {
		const free = await new Promise<boolean>(function(resolve) {
			const probe = net.createServer();

			probe.once("error", () => {
				resolve(false);
			});
			probe.once("listening", () => probe.close(() => {
				resolve(true);
			}));
			probe.listen(port, "127.0.0.1");
		});

		if (free) {
			return port;
		}
	}

	return start;
}

const ownCache = (root: string) => path.join(root, "node_modules/.vite", String(process.pid));

export function getViteDevServer(root: string, plugins: Plugin[] = [], { server, watch = true }: { "server"?: http.Server; "watch"?: boolean } = {}): Promise<ViteDevServer> {
	// Start from the shared repo defaults (esnext, logLevel, worker format, …) so the
	// dev server matches the build configs instead of re-specifying its own base. `plugins` (empty by
	// default) lets a consumer inject transforms on the FIRST call that creates the singleton — e.g. util/mcp
	// injects the capability-gating builtin-rewrite for tool modules. A no-op in production (no dev server).
	shared[SERVER] ??= (async function() {
		// HMR on its own free port so a stale holder of the default (24678) can't silently break hot reload.
		// Or on its caller's own server, which needs no second port.
		const hmrPort = server === undefined
			? await firstFreePort(24678)
			: undefined;

		return createViteServer(mergeConfig(defaults, {
			"root": root,
			"appType": "custom",
			// One that doesn't watch is a test's, and tests run at once: servers that share a cache each write it over while
			// another's page loads from it, and that page is left empty, or reloads halfway (504, Outdated Optimize Dep).
			...(watch
				? {}
				: { "cacheDir": ownCache(root) }),
			"plugins": plugins,
			// allowedHosts: this dev server is often mounted on an app reached through a
			// tunnel/proxy (e.g. a *.loca.lt webhook), and Vite's default host check would
			// 403 those requests. It's a dev-only server, so trust any host.
			// hmr: middleware mode runs HMR on its own WS server; pin it to a free port (clientPort so the
			// browser connects there) so a stale holder of 24678 can't silently break hot reload.
			"server": {
				"middlewareMode": true,
				"allowedHosts": true,
				"hmr": server === undefined
					? { "port": hmrPort, "clientPort": hmrPort }
					: { "server": server },
				...(watch
					? {}
					: { "watch": null })
			},
			"esbuild": { "jsx": "automatic", "jsxImportSource": "jsx-async-runtime" },
			"optimizeDeps": {
				"rolldownOptions": {
					"plugins": [
						polyfillNodeRolldown(["fs", "path", "url", "util"])
					]
				}
			},
			"publicDir": false
		}));
	}());

	return shared[SERVER];
}

let entered = false;

/**
 * Dev "quine" guard. On the FIRST call (the tsx entry, in dev) it spins up the shared Vite server and
 * re-enters the calling entry through SSR, then returns `true` so the caller skips its app body — the
 * re-entry will run it. On the re-entry pass (and in production) it returns `false` → run the app body,
 * now in ONE module graph with the routes/tools it loads.
 *
 * The two passes are told apart by the module-level `entered` flag, NOT `import.meta.env.SSR`: this
 * module is externalized from Vite (it's a node_module), so it's a single instance across both passes.
 * That also means a consumer never has to read `import.meta.env` — which Vite's SSR module runner
 * forbids reading dynamically anyway.
 *
 * Usage:  if (!(await bootstrapOrRun(import.meta.url, appRoot))) { ...app body... }
 */
export async function bootstrapOrRun(metaUrl: string, root: string, plugins: Plugin[] = []): Promise<boolean> {
	if (process.env["NODE_ENV"] === "production" || entered) {
		return false;
	}

	entered = true;

	const vite = await getViteDevServer(root, plugins);

	await vite.ssrLoadModule("/" + path.relative(root, url.fileURLToPath(metaUrl)).replace(/\\/gu, "/"));

	return true;
}

/** Serve one package directory in dev (Vite middleware + manual HTML, since
 *  getViteDevServer uses appType:"custom"). */
/** A running `serve()`: where it listens, and how to stop it. */
export interface DevServer {
	"url": string;
	"port": number;
	/** Stop listening — and, by default, the shared Vite dev server too (its watchers keep a process alive: a test that
	 *  owns the server stops it all; pass `{ vite: false }` if something else in the process still uses it). */
	"close": (options?: { "vite"?: boolean }) => Promise<void>;
}

/**
 * Serve `appRoot` (its HTML pages and what they load) with the shared Vite dev server on `port` (0: any free port).
 * Resolves once it's listening, with where and how to stop it — so a script or a test can own the server. It says where
 * `page` is, the one to open first. A test, whose files don't change, needn't `watch` them.
 */
export async function serve(appRoot: string, port = 5173, { page = "", watch = true } = {}): Promise<DevServer> {
	const server = http.createServer();
	const vite = await getViteDevServer(appRoot, [componentPages()], { "server": server, "watch": watch });

	server.on("request", (req, res) => {
		vite.middlewares(req, res, async () => {
			try {
				const [urlPath] = (req.url ?? "/").split("?");
				let file = urlPath.slice(1);

				if (file === "" || file.endsWith("/")) {
					file += "index.html";
				}

				if (!file.endsWith(".html") || !fs.existsSync(path.join(appRoot, file))) {
					file = "index.html";
				}

				if (!fs.existsSync(path.join(appRoot, file))) {
					res.statusCode = 404;
					res.end();

					return;
				}

				const html = await vite.transformIndexHtml("/" + file, await fs.readFile(path.join(appRoot, file)), req.url);

				res.setHeader("content-type", "text/html");
				res.end(html);
			} catch (err) {
				vite.ssrFixStacktrace?.(err as Error);
				res.statusCode = 500;
				res.end(String((err as Error)?.stack ?? err));
			}
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, () => {
			resolve();
		});
	});

	const bound = (server.address() as net.AddressInfo).port;
	const url = `http://localhost:${bound}/`;

	log.info(`${path.basename(appRoot)} → ${url}${page}`);

	return {
		"url": url,
		"port": bound,
		"close": async ({ "vite": closeVite = true } = {}) => {
			await new Promise<void>((resolve) => {
				server.close(() => {
					resolve();
				});
			});

			if (closeVite) {
				delete shared[SERVER];
				await vite.close();

				if (!watch) {
					await fs.rm(ownCache(appRoot), { "recursive": true, "force": true });
				}
			}
		}
	};
}

/** An Express view engine callback. */
type ViewEngine = (filePath: string, options: object, callback: (error: unknown, html?: string) => void) => Promise<void>;

/**
 * Express view engine for full-page TSX views, rendered through `vite` — the shared dev server
 * server.ts also mounts as middleware, passed in so the sharing is explicit. A view's default
 * export returns the whole <html> document; we SSR-load it, stringify the JSX, strip the void-
 * element close tags jsx-async-runtime emits (parse5 in `transformIndexHtml` rejects `</meta>`
 * etc.), then run the transform. A `route` prop, if present, is the transform url. Wire with
 * `server.engine("tsx", tsxEngine(await getViteDevServer(root)))`.
 */
export function tsxEngine(vite: ViteDevServer): ViewEngine {
	return async function(filePath, options, callback) {
		try {
			const props = options as Record<string, unknown>;
			const moduleId = "/" + path.relative(vite.config.root, filePath).replace(/\\/gu, "/");

			const { "default": Page } = await vite.ssrLoadModule(moduleId);
			const document = "<!doctype html>\n" + (await jsxToHtml(await Page(props))).replace(VOID_CLOSE_TAGS, "");

			callback(null, await vite.transformIndexHtml((props["route"] as string) ?? "/", document));
		} catch (error) {
			vite.ssrFixStacktrace?.(error as Error);
			callback(error);
		}
	};
}
