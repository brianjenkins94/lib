import * as path from "node:path";
import { mapAsync } from "@brianjenkins94/util/array";
import { exec } from "@brianjenkins94/util/exec";
import * as fs from "@brianjenkins94/util/fs";
import { isHidden } from "./server";

const ROOT = path.join(import.meta.dirname, "..", "..");
const SITE = path.join(import.meta.dirname, "dist");

const tracked = await exec("git", ["-C", ROOT, "ls-files", "-z"]);

if (!tracked.ok) {
	throw new Error(`Unable to list lib's files: ${tracked.stderr}`);
}

const files = tracked.stdout.split("\0").filter((file) => file !== "" && !file.split("/").some(isHidden) && fs.existsSync(path.join(ROOT, file)));

await fs.rm(SITE, { "recursive": true, "force": true });

await mapAsync(files, async function(file) {
	await fs.mkdir(path.dirname(path.join(SITE, file)), { "recursive": true });
	await fs.copyFile(path.join(ROOT, file), path.join(SITE, file));
}, { "concurrency": 16 });

await fs.copyFile(path.join(import.meta.dirname, "index.html"), path.join(SITE, "index.html"));
await fs.writeFile(path.join(SITE, "tree.txt"), files.map((file) => "./" + file).join("\n"));
