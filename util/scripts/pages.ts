import type { Logger } from "@brianjenkins94/util/logger";
import * as path from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { createGunzip, createGzip } from "node:zlib";
import { mapAsync } from "@brianjenkins94/util/array";
import { isEntry } from "@brianjenkins94/util/env";
import { find } from "@brianjenkins94/util/find";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { componentPages, COMPONENTS, componentsIn, hasComponentPage } from "@brianjenkins94/util/vite/plugins/componentPages";
import tarStream from "tar-stream";
import * as vite from "vite";

export function pagePath(workspace: string, repo: string) {
	if (workspace === "." || workspace === "packages/" + repo) {
		return "";
	}

	return workspace.replace(/^packages\//u, "");
}

// A sibling workspace taken by file: is installed from its tarball on Pages, where a consumer can reach it.
export function tarballDependencies(dependencies: Record<string, string> | undefined, workspace: string, owner: string, repo: string) {
	if (dependencies === undefined) {
		return undefined;
	}

	return Object.fromEntries(Object.entries(dependencies).map(function([name, spec]) {
		if (!spec.startsWith("file:")) {
			return [name, spec];
		}

		const sibling = path.posix.join(workspace, spec.slice("file:".length));

		if (sibling.startsWith("..")) {
			throw new Error(workspace + "'s " + name + " is outside the repository, so it has no tarball to depend on.");
		}

		return [name, "https://" + owner + ".github.io/" + repo + "/" + sibling + "@latest.tgz"];
	}));
}

function viteConfigOf(root: string) {
	return fs.readdirSync(root).find((name) => /^vite\.config\.[cm]?[jt]s$/u.test(name));
}

export function hasPage(root: string) {
	return fs.existsSync(path.join(root, "index.html")) || viteConfigOf(root) !== undefined || hasComponentPage(root);
}

function isHidden(entry: string) {
	return entry !== "." && path.basename(entry).startsWith(".");
}

export async function collectFiles(root: string, patterns = ["."]) {
	const files: Record<string, Buffer> = {};

	for (const pattern of patterns) {
		const found = (await find(path.join(root, pattern)).type("f").prune(isHidden).exec()).filter((file) => !file.endsWith(".map") && !isHidden(file));

		await mapAsync(found, async function(absolute) {
			files[path.relative(root, absolute).replace(/\\/gu, "/")] = await fs.readFile(absolute, { "encoding": null });
		}, { "concurrency": 16 });
	}

	return files;
}

export async function buildPage(root: string, parent: Logger = log) {
	using span = parent.span("util.scripts.pages.build", { "root": root });

	let directory: string;

	if (viteConfigOf(root) === undefined) {
		directory = await fs.mkdtemp(path.join(fs.tmpdir(), "util-page-"));

		await vite.build({
			"root": root,
			"base": "./",
			"configFile": false,
			"logLevel": "warn",
			"plugins": [componentPages()],
			"build": { "outDir": directory, "emptyOutDir": true }
		});
	} else {
		const config = await vite.resolveConfig({ "root": root }, "build", "production");

		directory = path.resolve(config.root, config.build.outDir);
	}

	try {
		if (!fs.existsSync(path.join(directory, "index.html"))) {
			span.info("No page", { "directory": directory });

			return undefined;
		}

		return await collectFiles(directory);
	} finally {
		if (viteConfigOf(root) === undefined) {
			await fs.rm(directory, { "recursive": true, "force": true });
		}
	}
}

// Each component's page, and the one to look through them on, where they're published on the site.
export async function buildComponentPages(root: string, site: string, parent: Logger = log) {
	const folder = path.join(root, COMPONENTS);

	await mapAsync(["", ...componentsIn(folder)], async function(name) {
		const files = await buildPage(path.join(folder, name), parent);
		const directory = path.join(site, COMPONENTS, name);

		// (the last build's, named by their content)
		await fs.rm(path.join(directory, "assets"), { "recursive": true, "force": true });
		await writeFiles(directory, files);
	}, { "concurrency": 4 });
}

export async function packFiles(files: Record<string, Buffer>, prefix = "") {
	const pack = tarStream.pack();
	const packed = buffer(pack.pipe(createGzip()));

	for (const [name, contents] of Object.entries(files).sort(([left], [right]) => (left < right
		? -1
		: 1))) {
		pack.entry({
			"name": prefix + name.replace(/\\/gu, "/"),
			"mtime": new Date("1985-10-26T08:15:00.000Z")
		}, contents);
	}

	pack.finalize();

	return packed;
}

export async function unpackFiles(archive: Buffer, prefix = "") {
	const extract = tarStream.extract();
	const files: Record<string, Buffer> = {};

	Readable.from([archive]).pipe(createGunzip()).pipe(extract);

	for await (const entry of extract) {
		const contents = await buffer(entry);

		if (entry.header.type === "file" && entry.header.name.startsWith(prefix)) {
			files[entry.header.name.slice(prefix.length)] = contents;
		}
	}

	return files;
}

export async function writeFiles(directory: string, files: Record<string, Buffer>) {
	await mapAsync(Object.entries(files), async function([name, contents]) {
		await fs.mkdir(path.dirname(path.join(directory, name)), { "recursive": true });
		await fs.writeFile(path.join(directory, name), contents);
	}, { "concurrency": 16 });
}

export async function stagePage(site: string, page: Record<string, Buffer>, latest: Record<string, Buffer>, inPlace = false) {
	await writeFiles(path.join(site, "prerelease"), page);

	if (latest === page) {
		if (!inPlace) {
			await writeFiles(site, page);
		}

		return;
	}

	if (inPlace) {
		await mapAsync(Object.keys(page), (name) => fs.rm(path.join(site, name), { "force": true }));
	}

	await writeFiles(site, latest);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	assert.equal(pagePath("packages/editor", "editor"), "");
	assert.equal(pagePath("packages/debug-mcp", "editor"), "debug-mcp");
	assert.equal(pagePath("components/monaco-vscode-api", "editor"), "components/monaco-vscode-api");
	assert.equal(pagePath(".", "silo"), "");
	assert.equal(pagePath("util", "lib"), "util");

	assert.deepEqual(tarballDependencies({
		"@brianjenkins94/backlog": "file:../backlog",
		"@brianjenkins94/util": "https://brianjenkins94.github.io/lib/util@latest.tgz",
		"isomorphic-git": "latest"
	}, "packages/silo", "brianjenkins94", "editor"), {
		"@brianjenkins94/backlog": "https://brianjenkins94.github.io/editor/packages/backlog@latest.tgz",
		"@brianjenkins94/util": "https://brianjenkins94.github.io/lib/util@latest.tgz",
		"isomorphic-git": "latest"
	});
	assert.throws(() => tarballDependencies({ "hub": "file:../../../hub" }, "packages/silo", "brianjenkins94", "editor"));

	const files = {
		"index.html": Buffer.from("<p>page</p>"),
		"assets/index.js": Buffer.from("console.log(1);")
	};
	const archive = await packFiles(files, "package/");

	assert.deepEqual(await unpackFiles(archive, "package/"), files);
	assert.deepEqual(await packFiles(files, "package/"), archive);

	const directory = await fs.mkdtemp(path.join(fs.tmpdir(), "util-pages-test-"));

	try {
		const page = path.join(directory, "page");
		const library = path.join(directory, "library");

		await writeFiles(page, {
			"index.html": Buffer.from("<!DOCTYPE html><script type=\"module\" src=\"./main.ts\"></script>"),
			"main.ts": Buffer.from("document.body.append(\"built\");")
		});
		await writeFiles(library, {
			"vite.config.mjs": Buffer.from("export default { \"build\": { \"lib\": { \"entry\": \"main.ts\", \"formats\": [\"es\"] } } };"),
			"main.ts": Buffer.from("export const built = true;")
		});

		const built = await buildPage(page);

		assert.ok(built?.["index.html"].toString().includes("./assets/"));
		assert.ok(Object.keys(built).some((name) => name.startsWith("assets/") && name.endsWith(".js")));
		assert.ok(hasPage(library));
		assert.equal(await buildPage(library), undefined);

		// A component with examples and no index.html has a page too, made from them.
		const components = path.join(directory, "components");
		const component = path.join(components, "status-line");

		await writeFiles(component, {
			"package.json": Buffer.from("{}"),
			"custom-elements.json": Buffer.from(JSON.stringify({ "modules": [{ "declarations": [{ "tagName": "status-line", "description": "How it went." }] }] })),
			"src/examples.ts": Buffer.from("export const examples = { \"It failed\": () => document.createElement(\"status-line\") };")
		});

		const shown = await buildPage(component);

		assert.ok(hasPage(component));
		assert.ok(shown["index.html"].toString().includes("./assets/"));
		assert.ok(Object.values(shown).some((contents) => contents.includes("It failed")));
		assert.ok(!fs.existsSync(path.join(component, "index.html")));

		// So has the folder it's in, naming each that has one. (Web Awesome is the repository's own.)
		await writeFiles(path.join(components, "node_modules/@awesome.me/webawesome"), {
			"package.json": Buffer.from("{}"),
			...Object.fromEntries(["styles/webawesome.css", ...["button", "details", "split-panel", "switch"].map((name) => `components/${name}/${name}.js`)].map((file) => ["dist/" + file, Buffer.from("")]))
		});
		await writeFiles(path.join(components, "shared"), { "package.json": Buffer.from("{}") });

		await writeFiles(path.join(components, "patterns"), { "app/comments.html": Buffer.from("<!-- 1. Someone else's -->\n<p>Kept to refer to</p>\n") });

		const docs = path.join(directory, "docs");

		await buildComponentPages(directory, docs);

		const listed = await collectFiles(path.join(docs, "components"));

		assert.ok(listed["index.html"] !== undefined && listed["status-line/index.html"] !== undefined);
		assert.ok(hasPage(components));
		assert.ok(Object.values(listed).some((contents) => contents.includes("How it went.") && contents.includes("\"status-line\"") && !contents.includes("\"shared\"")));

		// Patterns are listed and shown as they're worked beside, and are in nothing that's built.
		assert.ok(Object.entries(listed).every(([file, contents]) => !file.includes("patterns") && !contents.includes("patterns/app") && !contents.includes("Kept to refer to")));

		await writeFiles(path.join(directory, "inline"), {
			"index.html": Buffer.from("<!DOCTYPE html><script type=\"module\">import \"./main.ts\";</script>"),
			"main.ts": Buffer.from("document.body.append(\"served\");")
		});

		const { getViteDevServer, serve } = await import("@brianjenkins94/util/vite/dev");
		const server = await serve(directory, 0, { "watch": false });

		try {
			const pageAt = async (address: string) => (await fetch(server.url + address)).text();

			assert.ok((await pageAt("components/patterns/app/comments/index.html")).includes("aria-label=\"Someone else's\""));
			assert.equal((await fetch(server.url + "components/patterns/app/missing/index.html")).status, 404);

			// A script written in a page is served as one, at the page's folder too.
			const [, script] = /src="([^"]+html-proxy[^"]+)"/u.exec(await pageAt("inline/"));
			const inline = await fetch(new URL(script.replaceAll("&amp;", "&"), server.url));

			assert.equal(inline.headers.get("content-type"), "text/javascript");
			assert.ok((await inline.text()).includes("/inline/main.ts"));

			// A test's server watches nothing, or what other tests write would reload its page.
			assert.deepEqual((await getViteDevServer(directory)).watcher.getWatched(), {});
		} finally {
			await server.close();
		}

		const site = path.join(directory, "site");
		const main = {
			"index.html": Buffer.from("main"),
			"main-abc.js": Buffer.from("")
		};
		const released = {
			"index.html": Buffer.from("released"),
			"main-def.js": Buffer.from("")
		};

		await writeFiles(site, main);
		await stagePage(site, main, released, true);

		assert.equal(await fs.readFile(path.join(site, "index.html")), "released");
		assert.equal(await fs.readFile(path.join(site, "prerelease", "index.html")), "main");
		assert.ok(!fs.existsSync(path.join(site, "main-abc.js")));
	} finally {
		await fs.rm(directory, { "recursive": true, "force": true });
	}
}
