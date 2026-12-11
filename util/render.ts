import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import * as ejs from "ejs";
import { mapEntries } from "./array";
import { getViteDevServer, jsxToHtml } from "./vite/dev";
import { polyfillNode } from "./vite/plugins/polyfillNode";
import { virtualFileSystem } from "./vite/plugins/virtualFileSystem";

let vite;

function isJsxAsyncRuntimeNode(object) {
	return (object.type === "tag" && "tag" in object && object.props && typeof object.props === "object") || (object.type === "textNode" && "text" in object);
}

// TODO: Can this be eliminated?
async function transform(root, route) {
	const result = await vite.build({
		"mode": "production",
		"root": root,
		"esbuild": {
			"jsx": "automatic",
			"jsxImportSource": "jsx-async-runtime"
		},
		"build": {
			"emptyOutDir": false,
			"rollupOptions": {
				"external": function(id, parentId, isResolved) {
					const result = !(id.startsWith(".") || [
						path.join(root, route),
						route
					].includes(id));

					//console.log(id, result);
					return result;
				},
				"input": route,
				"output": {
					"preserveModules": true
				},
				"preserveEntrySignatures": "exports-only",
				"treeshake": false
			},
			"sourcemap": "inline",
			"minify": false
			//"write": false
		},
		"define": {
			"import.meta.url": "location.pathname",
			"process": "{ \"env\": {} }"
		},
		"plugins": [
			virtualFileSystem({
				[route]: await fs.readFile(path.join(root, route))
			})
		],
		"publicDir": false
	});

	return path.join(root, "dist", result.output[0].fileName);
}

export async function render(template, data = {}, { useVite = false, root = undefined, route = undefined, base = "/", url = undefined, outDir = undefined, ...options } = {}) {
	// Convert the object values to strings
	// eslint-disable-next-line require-atomic-updates -- `data` is this call's own, so nothing else writes it while the entries are mapped.
	data = await mapEntries(data, async function([key, value]) {
		if (typeof value !== "function" && typeof value === "object") {
			if (isJsxAsyncRuntimeNode(value)) {
				value = await jsxToHtml(value);
			} else {
				value = JSON.stringify(value);
			}
		}

		return [key, value];
	});

	// Convert the function values to strings
	// eslint-disable-next-line require-atomic-updates -- `data` is this call's own, so nothing else writes it while the entries are mapped.
	data = await mapEntries(data, async function([key, value]) {
		if (typeof value === "function") {
			value = ejs.render(value.toString().substring(value.toString().indexOf("{") + 1, value.toString().lastIndexOf("}")), data, { "openDelimiter": "\"<", "closeDelimiter": ">\"" }).trim();

			if (useVite) {
				// eslint-disable-next-line require-atomic-updates -- Two renders racing here import the same module, so either assignment caches the same one.
				vite ??= await import("vite");

				const routeHandler = await fs.readFile(await transform(root, route));

				const result = await vite.build({
					"mode": "production",
					"root": root,
					"build": {
						"rollupOptions": {
							"input": "index.tsx",
							"preserveEntrySignatures": "allow-extension"
						},
						"minify": false,
						"write": false
					},
					"plugins": [
						polyfillNode(),
						virtualFileSystem({
							"index.tsx": [
								routeHandler,
								value
							].join("\n")
						})
					]
				});

				value = result.output[0].code
					// TODO: Is this still needed?
					// Undo import_
					.replace(/import_.+?\./gu, "")
					.replace(/^(import .*? from (?:'|")[^\\./]+?(?:'|");)$/gmu, "");
			}
		}

		return [key, value];
	});

	template = await fs.readFile(template);

	let html;

	while (html === undefined) {
		try {
			html = ejs.render(template, data, options);
		} catch (error) {
			const message = error.toString().split("\n").pop();

			console.error(message);

			const match = (/(.+) is not defined/ui.exec(message) ?? []).pop();

			if (match === undefined) {
				throw error;
			}

			// eslint-disable-next-line require-atomic-updates -- `data` is this call's own, so nothing else writes it between renders.
			data[match] = "";
		}
	}

	if (useVite && process.env["NODE_ENV"] === "production") {
		// eslint-disable-next-line require-atomic-updates -- Two renders racing here import the same module, so either assignment caches the same one.
		vite ??= await import("vite");

		const result = await vite.build({
			"mode": "production",
			"root": root,
			"base": base,
			"build": {
				"emptyOutDir": false,
				"outDir": outDir,
				"target": "ESNext",
				"rollupOptions": {
					"input": "index.html"
				},
				"minify": false
			},
			"define": {
				"import.meta.url": "location.pathname"
			},
			"plugins": [
				polyfillNode(),
				virtualFileSystem({
					"index.html": html
				}),
				(function transform() {
					let external;

					return {
						"name": "transform",
						"enforce": "post",
						"configResolved": async function(config) {
							external = config.build.rollupOptions.external ?? Object.keys(JSON.parse(await fs.readFile(fs.closest(root, "package.json")))["devDependencies"] ?? {});
						},
						"transform": function(code, id) {
							if (id.endsWith(".html")) {
								return;
							}

							const result = code.replace(new RegExp(`(?!['"])(?!['"]$).*?(?<!\\/\\* @__PURE__ \\*\\/ )\\b(${external.join("|")})\\b(?!['"])`, "gu"), function(line, match) {
								return line.startsWith("import")
									? line
									: line.replace(match, "/* @__PURE__ */ " + match);
							});

							return result;
						}
					};
				})()
			],
			"publicDir": false
		});

		html = result.output.find(({ fileName }) => fileName === "index.html").source;
	} else if (useVite) {
		html = await (await getViteDevServer(root)).transformIndexHtml(url ?? "/", html);
	}

	return html;
}

/**
 * Express view engine adapter over `render`: `server.engine("ejs", ejsEngine(root, outDir))`.
 * Plain `render` by default; when a route sets `useVite: true` in the render options it runs
 * the full-page Vite pass (dev = the shared server's `transformIndexHtml`, prod = a build into
 * `outDir`). `route` is threaded through as the Vite url.
 */
export function ejsEngine(root, outDir) {
	return async function(filePath, options, callback) {
		try {
			callback(null, await render(filePath, options, options["useVite"] === true
				? {
						"useVite": true,
						"root": root,
						"base": "/",
						"url": options["route"],
						"outDir": outDir
					}
				: { "root": root, "route": options["route"] }));
		} catch (error) {
			callback(error);
		}
	};
}
