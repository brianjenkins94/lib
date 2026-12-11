export function camelCaseToTitleCase(string) {
	return string.replace(/(^[a-z])|([A-Z])/gu, function(match) {
		return /[a-z]/u.test(match)
			? match.toUpperCase()
			: " " + match;
	});
}

export function kebabCaseToPascalCase(string) {
	return string.replace(/(^\w|-\w)/gu, function(match) {
		return match.replace(/-/u, "").toUpperCase();
	});
}

export function pascalCaseToKebabCase(string) {
	return string.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
}

export function pascalCaseToScreamingSnakeCase(string) {
	return string.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toUpperCase();
}

export function titleCaseToKebabCase(string) {
	return string.replace(/([a-z0-9])\s+([a-z])/gui, "$1-$2").toLowerCase();
}

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/gu, (character) => ({
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		"\"": "&quot;",
		"'": "&#39;"
	}[character] ?? character));
}

export function equalsIgnoreCase(left, right) {
	return left.localeCompare(right, undefined, { "sensitivity": "base" }) === 0;
}

export function toTitleCase(string) {
	return string.replace(/(^|\s)\S/gu, function(match) {
		return match.toUpperCase();
	});
}

export function humanize(name: string): string {
	const words = name
		.replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
		.replace(/[_-]+/gu, " ")
		.toLowerCase()
		.trim()
		.split(/\s+/u);

	return words[0] === undefined || words[0] === ""
		? name
		: words[0].charAt(0).toUpperCase() + words[0].substring(1) + (words.length > 1
			? " " + words.slice(1).join(" ")
			: "");
}

export function slugify(text: string, maxLength?: number): string {
	const slug = text
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, "-")
		.replace(/-+/gu, "-")
		.replace(/^-|-$/gu, "");

	return maxLength === undefined
		? slug
		: slug.substring(0, maxLength).replace(/-$/u, "");
}

export function bracesToColons(path: string): string {
	return path.replace(/\{([^}]+)\}/gu, ":$1");
}

export function dedent(input) {
	input = input
		.replace(/^\t+/gmu, function(match) {
			return " ".repeat(match.length * 4);
		});

	const indentationWidth = (/^ {2,}/mu.exec(input) ?? [""])[0].length;

	return input
		.replace(/^(?:[^\S\n]*\n)+(?=[^\S\n]*\S)/mu, "")
		.replace(new RegExp("^( {" + indentationWidth + "})", "gmu"), "")
		.replace(/^\n|(?<=\n) +$/gu, "");
		//.replace(/^ +/gmu, function(match) {
		//  return "\t".repeat(match.length / 4);
		//});
}

export function indent(input) {
	input = input
		.replace(/^\t+/gmu, function(match) {
			return " ".repeat(match.length * 4);
		});

	const indentationWidth = (/^ {2,}/mu.exec(input) ?? [""])[0].length;

	return input.trim().split("\n").map((line, index) => " ".repeat(index && indentationWidth - 4) + line).join("\n");
}

export async function replaceAsync(regex, input, callback = async (execResults: RegExpExecArray) => Promise.resolve(execResults[1])) {
	regex = new RegExp(regex.source, [
		...new Set([...regex.flags, "d"])
	].join(""));

	const output = [];

	let index = input.length;
	let origin = 0;
	let result = regex.exec(input);

	while (result !== null) {
		index = result.indices[1][1] + 1;

		output.push(input.substring(origin, result.indices[1][0] - 1), await callback(result));

		origin = index;
		result = regex.exec(input);
	}

	output.push(input.substring(index));

	return output.join("");
}

export function longestCommonPrefix([first, ...strings]) {
	const result = [];

	for (let x = 0; x < first.length; x++) {
		const char = first[x];

		if (!strings.every((string) => string[x] === char)) {
			break;
		}

		result.push(char);
	}

	return result.join("");
}
