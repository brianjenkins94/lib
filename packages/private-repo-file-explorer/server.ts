import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { createServer } from "@brianjenkins94/util/server";
import { render } from "@brianjenkins94/util/template";
import mime from "mime/lite";

const PAGE = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "index.html");

// What README's `find` leaves out of tree.txt, so a folder shows the same here as it does on Pages.
export function isHidden(name: string) {
	return name.startsWith(".") || name === "node_modules";
}

async function readIfThere(file: string, otherwise: string) {
	return fs.existsSync(file)
		? fs.readFile(file)
		: otherwise;
}

async function describe(directory: string) {
	const remotes = await readIfThere(path.join(directory, ".git", "config"), "");
	const [, username = "", repository = path.basename(directory)] = /github\.com[/:]([^/\s]+)\/(\S+?)(?:\.git)?$/mu.exec(remotes) ?? [];
	const { description = "" } = JSON.parse(await readIfThere(path.join(directory, "package.json"), "{}"));

	return {
		"username": username,
		"repository": repository,
		"description": description
	};
}

export function createExplorer(directory: string) {
	const root = path.resolve(directory);
	const server = createServer();

	function locate(pathname: string) {
		const segments = decodeURIComponent(pathname).split(/[/\\]/u).filter((segment) => segment !== "");
		const located = path.join(root, ...segments);

		return segments.some(isHidden) || !fs.existsSync(located)
			? undefined
			: located;
	}

	server.get("/", async () => ({
		"statusCode": 200,
		"headers": { "Content-Type": "text/html" },
		"body": render(await fs.readFile(PAGE), await describe(root))
	}));

	server.get("/~/*", async function(request, response) {
		const folder = locate(request.params[0]);

		if (folder === undefined || !(await fs.stat(folder)).isDirectory()) {
			return { "statusCode": 404 };
		}

		const entries = (await fs.readdir(folder, { "withFileTypes": true })).filter((entry) => !isHidden(entry.name));

		return response.json({
			"files": entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name),
			"folders": entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
		});
	});

	server.get("/*", async function(request) {
		const file = locate(request.params[0]);

		if (file === undefined || !(await fs.stat(file)).isFile()) {
			return { "statusCode": 404 };
		}

		return {
			"statusCode": 200,
			"headers": { "Content-Type": mime.getType(file) ?? "text/plain" },
			"body": await fs.readFile(file, { "encoding": null })
		};
	});

	return server;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { once } = await import("node:events");

	const directory = await fs.mkdtemp(path.join(fs.tmpdir(), "private-repo-file-explorer-"));
	const image = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0xFF, 0x00]);

	await fs.mkdir(path.join(directory, "docs", "a folder"), { "recursive": true });
	await fs.mkdir(path.join(directory, "node_modules"));
	await fs.writeFile(path.join(directory, ".env"), "SECRET=1");
	await fs.writeFile(path.join(directory, "docs", "a folder", "logo.png"), image);
	await fs.writeFile(path.join(directory, "package.json"), JSON.stringify({ "description": "Shared <here>" }));
	await fs.mkdir(path.join(directory, ".git"));
	await fs.writeFile(path.join(directory, ".git", "config"), "[remote \"origin\"]\n\turl = git@github.com:brianjenkins94/lib.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n");

	const explorer = createExplorer(directory);
	const listening = explorer.listen({ "port": 0, "host": "localhost" });

	try {
		await once(listening, "listening");

		const base = "http://localhost:" + (listening.address() as import("node:net").AddressInfo).port;
		const page = await (await fetch(base + "/")).text();

		assert.ok(page.includes("https://github.com/brianjenkins94/lib\""));
		assert.ok(page.includes("Shared &lt;here&gt;"));

		assert.deepEqual(await (await fetch(base + "/~/")).json(), {
			"files": ["package.json"],
			"folders": ["docs"]
		});
		assert.deepEqual(await (await fetch(base + "/~/docs/a%20folder/")).json(), {
			"files": ["logo.png"],
			"folders": []
		});
		assert.deepEqual(Buffer.from(await (await fetch(base + "/docs/a%20folder/logo.png")).arrayBuffer()), image);

		for (const hidden of [
			"/.env",
			"/%2Eenv",
			"/docs/..%2F.env",
			"/..%2F" + path.basename(directory) + "%2Fpackage.json"
		]) {
			assert.equal((await fetch(base + hidden)).status, 404, hidden);
		}
	} finally {
		listening.close();
		await fs.rm(directory, { "recursive": true, "force": true });
	}
}
