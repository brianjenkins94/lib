import type { Plugin } from "vite";
import { isEntry } from "@brianjenkins94/util/env";
import { parseSync } from "vite";

// A module's code without its inline tests. A bundle is never the entry, so they can't run in it: `isEntry(import.meta)`'s
// block goes, top-level `await` and all, which a CommonJS bundle couldn't hold, and so does what only it imports. It's
// blanked rather than cut, so every position after it, and a source map, stays where it was.
export function withoutInlineTests(code: string, file = "module.ts"): string {
	if (!code.includes("isEntry(import.meta)")) {
		return code;
	}

	const { program } = parseSync(file.split("?")[0], code);
	let blanked = code;

	for (const statement of program.body) {
		if (statement.type === "IfStatement" && code.slice(statement.test.start, statement.test.end) === "isEntry(import.meta)") {
			blanked = blanked.slice(0, statement.start) + code.slice(statement.start, statement.end).replaceAll(/[^\n]/gu, (character) => " ".repeat(character.length)) + blanked.slice(statement.end);
		}
	}

	return blanked;
}

export function inlineTests(): Plugin {
	return {
		"name": "inline-tests",
		"enforce": "post",
		"transform": function(code, id) {
			const blanked = withoutInlineTests(code, id);

			return blanked === code
				? undefined
				: { "code": blanked, "map": null };
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const module = [
		"import { isEntry } from \"@brianjenkins94/util/env\";",
		"",
		"export const answer: number = 42;",
		"",
		"if (isEntry(import.meta)) {",
		"\tconst assert = (await import(\"node:assert\")).strict;",
		"",
		"\tassert.equal(answer, 42);",
		"}",
		""
	].join("\n");

	// a bundle leaves out the block under isEntry(import.meta), top-level await and all, and keeps the rest where it was
	const bundled = withoutInlineTests(module);

	assert.equal(bundled.includes("await"), false);
	assert.equal(bundled.includes("assert"), false);
	assert.ok(bundled.includes("export const answer: number = 42;"));
	assert.equal(bundled.length, module.length);
	assert.deepEqual(parseSync("module.ts", bundled).errors, []);

	// each block is blanked to its length in code units, an emoji's two included, so a second block is found where it is,
	// as two ports' tests are in one pre-bundled chunk
	const twice = [
		"export const answer = 42;",
		"if (isEntry(import.meta)) {",
		"\tconsole.log(\"😀\");",
		"}",
		"if (isEntry(import.meta)) {",
		"\tconsole.log(answer);",
		"}",
		""
	].join("\n");
	const both = withoutInlineTests(twice);

	assert.equal(both.length, twice.length);
	assert.equal(both.trim(), "export const answer = 42;");

	// a module without one is left as it is
	assert.equal(withoutInlineTests("export const answer = 42;\n"), "export const answer = 42;\n");
}
