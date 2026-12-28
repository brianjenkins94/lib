import type { Plugin } from "vite";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";

// The folder a repository's components are in, which is their pages' address too.
export const COMPONENTS = "components";

// Pieces of interface to refer to, in the components' folder: an HTML file for each page of them, by set
// (components/patterns/app/comments.html). They may be someone else's, so util-dev alone shows them: no build has them.
const PATTERNS = "patterns";

const MANIFEST = "custom-elements.json";
const EXAMPLES = "src/examples.ts";
const MODULES = {
	"virtual:show-examples": "examples",
	"virtual:show-components": "components"
};
// What the components' page is made of, from the repository whose components they are.
const WEB_AWESOME = [
	"styles/webawesome.css",
	"components/button/button.js",
	"components/details/details.js",
	"components/split-panel/split-panel.js",
	"components/switch/switch.js"
];

const has = (root: string, file: string) => fs.existsSync(path.join(root, file));

// A component's page is made from its examples, which `src/examples.ts` exports, and its custom elements manifest. One with
// an index.html of its own has that instead.
function hasExamples(root: string) {
	return has(root, MANIFEST) && has(root, EXAMPLES) && !has(root, "index.html");
}

// The components in a folder that have a page, published where it is.
export function componentsIn(root: string) {
	return fs.readdirSync(root).filter(function(name) {
		const folder = path.join(root, name);

		return has(folder, MANIFEST) && (has(folder, "index.html") || hasExamples(folder)) && JSON.parse(fs.readFileSync(path.join(folder, "package.json")))["private"] !== true;
	}).sort();
}

function patternsIn(root: string) {
	const patterns = path.join(root, PATTERNS);

	return fs.existsSync(patterns)
		? fs.readdirSync(patterns).filter((set) => fs.statSync(path.join(patterns, set)).isDirectory()).flatMap((set) => fs.readdirSync(path.join(patterns, set)).filter((file) => file.endsWith(".html")).map((file) => [PATTERNS, set, file.slice(0, -".html".length)].join("/"))).sort()
		: [];
}

// The scripts of the Web Awesome elements that `html` has, of those the repository's copy has.
function elementsIn(html: string, repository: string) {
	return [...new Set([...html.matchAll(/<wa-([a-z-]+)/gu)].map(([, name]) => `components/${name}/${name}.js`))].filter((file) => has(repository, "node_modules/@awesome.me/webawesome/dist/" + file)).sort();
}

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\"", "&quot;");

// A component with examples has one, and so has a folder of components, to look through them on.
export function hasComponentPage(root: string) {
	return fs.existsSync(root) && (hasExamples(root) || (!has(root, "index.html") && !has(root, "package.json") && componentsIn(root).length > 0));
}

function html(script: string[], body = "") {
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<script type="module">
${script.map((line) => "\t\t" + line).join("\n")}
	</script>
</head>
<body class="wa-stack">
${body}</body>
</html>
`;
}

// A page of patterns, in Web Awesome's own look: each under its name, which is the comment before it (<!-- 1. Simple -->).
function patternPage(file: string, repository: string) {
	const text = fs.readFileSync(file);
	const [, ...parts] = text.split(/<!-- \d+\. (.+?) -->\n/u);
	const title = escaped(path.basename(file, ".html"));

	return html([
		`import "@awesome.me/webawesome/dist/${WEB_AWESOME[0]}";`,
		...elementsIn(text, repository).map((element) => `import "@awesome.me/webawesome/dist/${element}";`),
		"",
		"const system = matchMedia(\"(prefers-color-scheme: dark)\");",
		"const follow = () => { document.documentElement.classList.toggle(\"wa-dark\", system.matches); };",
		"",
		`document.title = "${title}";`,
		"system.addEventListener(\"change\", follow);",
		"follow();"
	], `<h1>${title}</h1>\n` + parts.flatMap((name, at) => (at % 2 === 0
		? [`<section class="wa-stack wa-gap-s" aria-label="${escaped(name)}">\n<h2 class="wa-heading-s">${escaped(name)}</h2>\n${parts[at + 1]}</section>\n`]
		: [])).join(""));
}

// The page of the folder at `root`, whose files are at `address`, with its `patterns` where they're to be shown.
function pageOf(root: string, address: string, patterns: string[] = []) {
	if (hasExamples(root)) {
		return html([
			"import { showExamples } from \"virtual:show-examples\";",
			`import manifest from "${address}/${MANIFEST}";`,
			`import { examples } from "${address}/${EXAMPLES}";`,
			"",
			"showExamples(manifest, examples);"
		]);
	}

	const components = componentsIn(root).map((name) => ({
		"name": name,
		"file": hasExamples(path.join(root, name))
			? EXAMPLES
			: "index.html"
	}));

	return html([
		...WEB_AWESOME.map((file) => `import "@awesome.me/webawesome/dist/${file}";`),
		"import { showComponents } from \"virtual:show-components\";",
		...components.flatMap(({ name, file }, at) => [
			`import manifest${String(at)} from "${address}/${name}/${MANIFEST}";`,
			`import source${String(at)} from "${address}/${name}/${file}?raw";`
		]),
		...patterns.map((name, at) => `import pattern${String(at)} from "${address}/${name}.html?raw";`),
		"",
		"showComponents([",
		...components.map(({ name, file }, at) => `\t{ "name": "${name}", "manifest": manifest${String(at)}, "source": { "name": "${file}", "text": source${String(at)} } },`),
		...patterns.map((name, at) => `\t{ "name": "${name}", "source": { "name": "${path.posix.basename(name)}.html", "text": pattern${String(at)} } },`),
		"]);"
	]);
}

// The root's page, and in development each folder's in it, as if its index.html were there.
export function componentPages(): Plugin {
	let root: string;
	let base: string;

	const isPage = (id: string) => path.resolve(id) === path.join(root, "index.html") && hasComponentPage(root);

	return {
		"name": "component-pages",
		"enforce": "pre",
		"config": function(config, { command }) {
			const at = path.resolve(config.root ?? "");
			const folder = [at, path.join(at, COMPONENTS)].find((candidate) => hasComponentPage(candidate));

			// (what they import is found from the pages, which aren't all on disk; and a repository's root holds more to watch
			// than its code)
			return folder === undefined
				? undefined
				: {
					"optimizeDeps": { "entries": [EXAMPLES, "*/" + EXAMPLES, "*/index.html"].map((file) => path.posix.join(path.relative(at, folder).replaceAll("\\", "/"), file)),
						// (found late, they'd reload the page)
						"include": command === "serve"
							? [
								...hasExamples(folder)
									? []
									: WEB_AWESOME.filter((file) => file.endsWith(".js")),
								...elementsIn(patternsIn(folder).map((name) => fs.readFileSync(path.join(folder, name + ".html"))).join(""), at)
							].map((file) => "@awesome.me/webawesome/dist/" + file)
							: []
					},
					// (one that doesn't watch stays so: to a test's, any file another test writes would reload its page halfway)
					"server": config.server?.watch === null
						? {}
						: { "watch": { "ignored": ["**/.silo/**", "**/docs/**"] } }
				};
		},
		"configResolved": function(config) {
			root = path.resolve(config.root);
			({ base } = config);
		},
		"resolveId": function(id) {
			if (Object.hasOwn(MODULES, id)) {
				return [".ts", ".js"].map((ending) => path.join(import.meta.dirname, "..", MODULES[id] + ending)).find((file) => fs.existsSync(file));
			}

			return isPage(id)
				? id
				: undefined;
		},
		"load": function(id) {
			return isPage(id)
				? pageOf(root, "")
				: undefined;
		},
		"configureServer": function(server) {
			server.middlewares.use(async function(request, response, next) {
				const [address] = request.url.split("?");
				const [, folder] = address.startsWith(base)
					? /^(.*)\/(?:index\.html)?$/u.exec(address.slice(base.length - 1)) ?? []
					: [];

				const at = path.join(root, folder ?? "");
				const pattern = new RegExp(`/${PATTERNS}/[\\w-]+/[\\w-]+$`, "u").test(folder ?? "") && fs.existsSync(at + ".html");

				if (folder === undefined || !(pattern || hasComponentPage(at))) {
					next();

					return;
				}

				try {
					const page = await server.transformIndexHtml(folder + "/index.html", pattern
						? patternPage(at + ".html", root)
						: pageOf(at, folder, patternsIn(at)));

					response.setHeader("content-type", "text/html");
					response.end(page);
				} catch (error) {
					next(error);
				}
			});
		}
	};
}
