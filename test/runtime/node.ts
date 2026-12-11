import { spawn } from "node:child_process";
import * as path from "node:path";
import * as url from "node:url";
import { __root } from "../../util/env";
import * as fs from "../../util/fs";

const files = process.argv.slice(2);

// Resolve util's imports as if util were installed on its own, not inside this repo (see isolate.mjs).
const isolate = url.pathToFileURL(path.join(__root, "test", "runtime", "isolate.mjs")).href;

// silo test runs each module with inline tests through this file, one at a time, and keeps its run. Run alone, it loads
// the modules silo skips, those without, so every module's imports are still found.
const items = files.length > 0
	? files
	: (await Array.fromAsync(fs.glob(path.join(__root, "util", "**", "*.ts"), {
			"exclude": function(fileName) {
				return /(?:^|[\\/])(?:node_modules|scripts)(?:[\\/]|$)/u.test(fileName);
			}
		}))).filter((file) => !fs.readFileSync(file).includes("isEntry(import.meta)"));

for (const item of items) {
	const command = [
		"npx",
		"tsx",
		"--import",
		isolate,
		item
	];

	console.log(">", command.join(" "));
	let child = spawn(command[0], command.slice(1), {
		"shell": true
		//"stdio": "inherit"
	});

	const added = new Set<string>();

	await new Promise<void>(function recurse(resolve, reject) {
		const buffer = [];

		child.stdout.pipe(process.stdout);
		child.stderr.on("data", function(chunk) {
			buffer.push(chunk);
		});

		child.on("close", async function(code) {
			if (code === 0) {
				resolve();

				return;
			}

			const stderr = Buffer.concat(buffer).toString();

			// Only a package is a peer to add. A missing module, the file itself or one it imports by path, is a failure.
			const [, packageName] = /Cannot find package '([^']+)'/u.exec(stderr) ?? [];

			if (packageName === undefined || added.has(packageName)) {
				process.stderr.write(stderr);
				reject(new Error(`${item} failed.`));

				return;
			}

			added.add(packageName);

			// Record the import as a PEER only — the point of this test: every util module's imports end up declared as
			// util's peers, discovered by running each file rather than hand-maintaining a manifest per file. (`pnpm add
			// --save-peer` would also write a devDependency.) `*` rather than a tag: pnpm rejects `latest` as a peer range.
			const manifestPath = path.join(__root, "util", "package.json");
			const manifest = JSON.parse(await fs.readFile(manifestPath));
			const peers = { ...manifest["peerDependencies"], [packageName]: "*" };

			manifest["peerDependencies"] = Object.fromEntries(Object.entries(peers).sort(([left], [right]) => left.localeCompare(right)));
			await fs.writeFile(manifestPath, JSON.stringify(manifest, undefined, 2) + "\n");

			// Then install with pnpm, like the install that built util/node_modules (root postinstall: `pnpm
			// --ignore-workspace install` per package; npm writing into a pnpm tree can crash reading its layout). pnpm's
			// autoInstallPeers installs the project's own missing peer; everything already present is only relinked, and
			// --ignore-scripts skips re-running every dependency's build. --no-frozen-lockfile: in CI pnpm defaults to a
			// frozen lockfile, which refuses exactly the manifest change we just made (ERR_PNPM_OUTDATED_LOCKFILE).
			const install = [
				"--ignore-workspace",
				"install",
				"--ignore-scripts",
				"--no-frozen-lockfile"
			];

			console.log(">", ["pnpm", ...install].join(" "), `(after adding peer ${packageName})`);
			const subprocess = spawn("pnpm", install, {
				"cwd": path.join(__root, "util"),
				"shell": true,
				"stdio": "inherit"
			});

			const installed = await new Promise(function(resolve) {
				subprocess.on("close", resolve);
			});

			if (installed !== 0) {
				reject(new Error(`Unable to install ${packageName}, a peer ${item} imports.`));

				return;
			}

			console.log(">", command.join(" "));
			child = spawn(command[0], command.slice(1), {
				"shell": true
				//"stdio": "inherit"
			});

			recurse(resolve, reject);
		});
	});
}
