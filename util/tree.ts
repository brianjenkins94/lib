import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { print } from "./logger";

async function readdir(directory) {
	const output = {
		"directories": [],
		"files": []
	};

	const fileNames = (await fs.readdir(directory)).filter((name) => !/^\.|node_modules/u.test(name));

	for (const fileName of fileNames) {
		if ((await fs.stat(path.join(directory, fileName))).isDirectory()) {
			output.directories.push(fileName);
		} else {
			output.files.push(fileName);
		}
	}

	function compare(left, right) {
		return left.localeCompare(right);
	}

	output.directories.sort(compare);
	output.files.sort(compare);

	return output;
}

const SYMBOLS = {
	"BRANCH": "├── ",
	"INDENT": "    ",
	"LAST_BRANCH": "└── ",
	"VERTICAL": "│   "
};

export async function tree(cwd = process.cwd(), preface = []) {
	if (preface.length === 0) {
		print(path.basename(cwd));
	}

	const { directories, files } = await readdir(cwd);

	for (const directory of directories) {
		const isLast = directories.indexOf(directory) === directories.length - 1 && files.length === 0;

		print([
			...preface,
			isLast ? SYMBOLS.LAST_BRANCH : SYMBOLS.BRANCH
		].join("") + directory);

		await tree(path.join(cwd, directory), [
			...preface,
			isLast ? SYMBOLS.INDENT : SYMBOLS.VERTICAL
		]);
	}

	for (const file of files) {
		const isLast = files.indexOf(file) === files.length - 1;

		print([
			...preface,
			isLast ? SYMBOLS.LAST_BRANCH : SYMBOLS.BRANCH
		].join("") + file);
	}
}

/*
if (isEntry(import.meta)) {
	tree();
}
*/
