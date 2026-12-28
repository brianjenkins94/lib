import type { Rule } from "eslint";
import { existsSync } from "node:fs";
import * as path from "node:path";
import antfu, { GLOB_SRC, GLOB_TS, GLOB_TSX } from "@antfu/eslint-config";
import css from "@eslint/css";
import js from "@eslint/js";
import { builtinRules } from "eslint/use-at-your-own-risk";
import tseslint from "typescript-eslint";

// --- L4: Brian's own preferences. The ONLY hand-maintained layer — accumulate overrides here (antfu's
//     rule ids: ts/*, style/*, or core). ---

// error = a human must fix it by hand. These are the NON-fixable rules Brian enforces (the severity pass
// below can't downgrade them — there's nothing to auto-fix).
const errors = {
	"ts/naming-convention": [
		"error",
		{
			"selector": "default",
			"format": ["camelCase"]
		},
		{
			"selector": "import",
			"format": ["camelCase", "PascalCase"]
		},
		{
			"selector": ["function", "variable"],
			"format": ["camelCase", "PascalCase", "UPPER_CASE"],
			"leadingUnderscore": "allowSingleOrDouble"
		},
		{
			"selector": ["parameter", "variable"],
			"modifiers": ["destructured"],
			"format": null
		},
		{ "selector": ["objectLiteralProperty", "objectLiteralMethod"], "format": null },
		{
			"selector": ["classProperty", "parameter"],
			"format": ["camelCase", "PascalCase"],
			"leadingUnderscore": "allow"
		},
		{
			"selector": ["typeLike", "enumMember"],
			"format": ["PascalCase"]
		}
	],
	"func-style": [
		"error",
		"declaration",
		{ "allowArrowFunctions": true }
	],
	"id-length": [
		"error",
		{
			"exceptions": ["$", "_", "x", "y", "z"],
			"properties": "never"
		}
	],
	"no-plusplus": [
		"error",
		{ "allowForLoopAfterthoughts": true }
	],
	"style/no-tabs": [
		"error",
		{ "allowIndentationTabs": true }
	],
	"node/prefer-global/buffer": ["error", "always"], // prefer the global `Buffer` over importing it — flags imports, not global use
	"node/prefer-global/process": ["error", "always"], // same for `process` — prefer the global, flag imports
	// node:test's test/it/describe/suite return promises the runner itself tracks — awaiting them is not the idiom.
	"ts/no-floating-promises": [
		"error",
		{
			"allowForKnownSafeCalls": [
				{
					"from": "package",
					"name": ["test", "it", "describe", "suite"],
					"package": "node:test"
				}
			]
		}
	],
	"ts/no-misused-promises": [
		"error",
		{ "checksConditionals": true, "checksSpreads": true, "checksVoidReturn": false }
	], // keep the real-bug checks (promise-in-conditional = forgotten await; spread-promise) loud; drop void-return (unavoidable async handlers; the one real case — async Promise executor — is covered by no-async-promise-executor)
	// Brian imports node:path / node:url as `* as path` / `* as url` (namespace) and calls `path.join`, `url.fileURLToPath`.
	// extendDefaultStyles:false drops unicorn's built-in opinions (it wants `default` for path). NOT auto-fixable — flags named imports, convert by hand.
	// namespace-only imports. path/url: Brian's `* as path`/`* as url` style. The fs wrapper (published as
	// @brianjenkins94/util/fs — the alias-only specifier, forced by no-restricted-imports below) mirrors node
	// fs, so `* as fs` → `fs.readFile` — never named. (import-style matches the literal specifier.)
	"unicorn/import-style": [
		"error",
		{
			"extendDefaultStyles": false,
			"styles": {
				"node:path": { "namespace": true },
				"path": { "namespace": true },
				"node:url": { "namespace": true },
				"url": { "namespace": true },
				"@brianjenkins94/util/fs": { "namespace": true }
			}
		}
	],
	// Categorically ban node fs — Brian uses his own wrapper (@brianjenkins94/util/fs; locally util/fs) that wraps
	// node fs with utf8 defaults + async helpers. allowTypeImports lets `import type` through (types have no wrapper
	// equivalent). NOT auto-fixable — convert by hand. The wrapper itself + sync-bound files are exempted in lib's eslint.config.ts.
	"ts/no-restricted-imports": [
		"error",
		{
			"paths": [
				{ "name": "fs", "message": "Use the fs wrapper: @brianjenkins94/util/fs (locally util/fs).", "allowTypeImports": true },
				{ "name": "node:fs", "message": "Use the fs wrapper: @brianjenkins94/util/fs (locally util/fs).", "allowTypeImports": true },
				{ "name": "fs/promises", "message": "Use the fs wrapper: @brianjenkins94/util/fs (locally util/fs).", "allowTypeImports": true },
				{ "name": "node:fs/promises", "message": "Use the fs wrapper: @brianjenkins94/util/fs (locally util/fs).", "allowTypeImports": true }
			]
		}
	]
};

// warn = the formatter handles it (auto-fixed on save, hidden in the IDE) OR it's a deliberate FYI. The
// severity pass already downgrades fixable rules automatically; the fixable style rules live here only
// because they carry Brian's custom OPTIONS — the `warn` severity keeps them consistent with that pass.
const warnings = {
	"ts/no-use-before-define": [
		"warn",
		{ "functions": false }
	],
	"max-depth": [
		"warn",
		{ "max": 5 }
	],
	"curly": ["warn", "all"], // require braces on ALL control statements. The unbraced beside one-liners in the existing source are AI artifacts, not Brian's style. Conflict-free now that antfu/if-newline is disabled (it was the rule that split one-liners onto a new line, oscillating with nonblock-statement-body-position:beside)
	"style/no-multi-spaces": [
		"warn",
		{ "ignoreEOLComments": true }
	], // clean stray runs (merge artifacts, accidental double-spaces) but leave aligned trailing // comments alone
	"object-shorthand": ["warn", "never"], // always long-form — `{ foo: foo }` not `{ foo }`, `key: function() {}` not `key() {}` — for properties AND methods alike
	"style/generator-star-spacing": [
		"warn",
		{ "before": true, "after": false }
	], // star glued to the NAME everywhere: `public *entries()` and `function *foo()` (antfu's default is `public* entries` / `function* foo`)

	// fixable style rules — warn (auto-fixed on save, hidden in IDE) but carrying Brian's custom options:
	"style/array-bracket-newline": ["warn", "consistent"],
	"style/array-element-newline": [
		"warn",
		{ "consistent": true, "multiline": true }
	],
	"style/function-call-argument-newline": ["warn", "consistent"],
	"style/function-paren-newline": ["warn", "consistent"],
	"style/space-before-function-paren": [
		"warn",
		{ "anonymous": "never", "named": "never", "asyncArrow": "always" }
	], // object form (not the string "never") so it only touches the 3 function types — leaves `catch (error)` spacing to Brian. asyncArrow "always" → `async (range) =>` keeps the space between `async` and the paren
	"style/quote-props": ["warn", "always"],
	"style/comma-dangle": ["warn", "never"],
	"style/brace-style": [
		"warn",
		"1tbs",
		{ "allowSingleLine": true }
	], // `} else {` on one line, not antfu's stroustrup (else on its own line)
	"style/arrow-parens": ["warn", "always"], // keep parens around single arrow params — don't strip them (antfu's as-needed)
	"style/operator-linebreak": [
		"warn",
		"before",
		{
			"overrides": { "=": "after" }
		}
	], // keep antfu's break-before for most operators, but assignment `=` stays at the END of the line, not the start of the next
	"style/object-property-newline": [
		"warn",
		{ "allowAllPropertiesOnSameLine": true }
	],
	"style/padding-line-between-statements": [
		"warn",
		{ "blankLine": "always", "prev": "*", "next": "return" },
		{
			"blankLine": "always",
			"prev": ["const", "let", "var"],
			"next": "*"
		},
		{
			"blankLine": "any",
			"prev": ["const", "let", "var"],
			"next": ["const", "let", "var"]
		},
		{ "blankLine": "always", "prev": "directive", "next": "*" },
		{ "blankLine": "always", "prev": "import", "next": "*" },
		{ "blankLine": "any", "prev": "import", "next": "import" },
		{ "blankLine": "always", "prev": "multiline-block-like", "next": "*" }
	],
	"prefer-destructuring": [
		"warn",
		{
			"AssignmentExpression": { "array": false, "object": false }
		}
	]
};

// downgrades = a plain error→warn severity flip and NOTHING else (no options). Just "I don't want this loud."
// Bin new rules here as you meet them. (Rules that ALSO carry options live in `warnings`.)
const downgrades = {
	"ts/no-loop-func": "warn",
	"ts/no-explicit-any": "warn",
	"no-nested-ternary": "warn", // nested ternaries are sometimes fine
	"no-continue": "warn",
	"sort-vars": "warn"
};

// squelched = rules that are RIGHT but the CODE currently violates them — temporarily downgraded to warn so
// CI (fails on errors, not warns) stays green. NOT `downgrades` (a permanent preference) and NOT `disabled`
// (gone for good): this is TECH DEBT. Fix the violations, then DELETE the entry to promote the rule back to its
// natural error severity. Emitted as its own severity-only block (below) so each rule KEEPS its options and
// only the severity changes. `// N` = live violation count when squelched (a priority hint; recount as you go).
const squelched = {
	"id-length": "warn", // 26
	"style/max-statements-per-line": "warn", // 22 — noise-candidate; consider `disabled` instead
	"ts/class-methods-use-this": "warn", // 17
	"ts/no-empty-function": "warn", // 14
	"camelcase": "warn", // 13 — redundant with ts/naming-convention; consider `disabled` instead
	"ts/require-await": "warn", // 10
	"ts/member-ordering": "warn", // 8
	"ts/no-floating-promises": "warn", // 5
	"require-unicode-regexp": "warn", // 5
	"ts/no-base-to-string": "warn", // 5
	"style/no-mixed-operators": "warn", // 4
	"ts/naming-convention": "warn", // 4
	"ts/ban-ts-comment": "warn", // 3
	"complexity": "warn", // 3
	"unicorn/prefer-dom-node-text-content": "warn", // 3
	"ts/prefer-promise-reject-errors": "warn", // 2
	"node/handle-callback-err": "warn", // 2
	"ts/no-misused-spread": "warn", // 2
	"ts/restrict-plus-operands": "warn", // 2
	"ts/no-deprecated": "warn", // 2
	"ts/no-invalid-this": "warn", // 1
	"ts/switch-exhaustiveness-check": "warn", // 1
	"guard-for-in": "warn", // 1
	"ts/restrict-template-expressions": "warn", // 1
	"ts/unbound-method": "warn", // 1
	"ts/default-param-last": "warn", // 1
	"style/no-tabs": "warn", // 1
	"ts/no-unnecessary-type-conversion": "warn", // 1
	"no-void": "warn", // 1
	"ts/no-misused-promises": "warn", // 1
	"no-empty": "warn", // 1
	"array-callback-return": "warn", // 1
	"no-cond-assign": "warn" // 1
};

const unsure = {
	// rules we're still deciding on — parked here while we live with them
	"ts/explicit-module-boundary-types": "off", // off for now — prefer functions whose return types trivially infer; but there are surely cases worth revisiting
	// whole no-unsafe-* family off: Brian uses `any` implicitly (dynamic data) and doesn't care to correct it right
	// now. Real signal though — REVISIT if/when tightening any-safety (esp. the "any leaking into types" trio).
	"ts/no-unsafe-member-access": "off",
	"ts/no-unsafe-call": "off",
	"ts/no-unsafe-assignment": "off",
	"ts/no-unsafe-argument": "off",
	"ts/no-unsafe-return": "off",
	"ts/no-unsafe-type-assertion": "off",
	"ts/no-unsafe-operand": "off"
};

const disabled = {
	// rules we've turned off
	"style/max-len": "off", // line length is a judgment call, not a hard limit — and tabs make the column math lie
	"test/no-import-node-test": "off", // tests run on node:test — no runner dependency. Its autofix rewrites the imports to vitest, which isn't installed: that's how war2's whole suite silently stopped loading (a "Linting" commit)
	"jsonc/sort-keys": "off", // like alphabetized keys in principle, but if it ever happens it should be a separate deliberate pass
	"sort-imports": "off", // TWO import sorters can't coexist — core sort-imports and antfu's perfectionist/sort-imports disagree on order and undo each other every --fix pass (circular fixes → non-deterministic import order on save). Defer to perfectionist (antfu's choice; the refill re-added this core one on top)
	"no-duplicate-imports": "off", // same story as sort-imports: core no-duplicate-imports isn't type-aware, so it flags a separate `import type {}` + `import {}` from one module — UNFIXABLE alongside consistent-type-imports, which auto-splits a merged inline-type import right back (the two rules undo each other every --fix). antfu's import/no-duplicates already catches REAL duplicates type-awarely AND allows the type+value split. Defer to it; the refill re-added this core one on top
	"sort-keys": "off", // same as jsonc/sort-keys — not a nag; a deliberate pass if ever
	"style/multiline-ternary": "off", // allow BOTH single-line and multiline ternaries — don't force either. "never" scrunched genuinely-multiline ones onto one line and hurt readability; "always" over-breaks short `a ? b : c`. Author's call.
	"antfu/no-top-level-await": "off", // top-level await is wanted (this very config is built on it)
	"no-console": "off", // would like better console discipline, but blanket-flagging every console.* doesn't get there
	"max-statements": "off", // raw statement count is a weak signal — `complexity` (kept on) is the better measure
	"max-lines-per-function": "off", // function length isn't the signal — `complexity` is
	"max-lines": "off", // whole-file line count isn't a meaningful cap either
	"ts/max-params": "off",
	"max-params": "off", // param count isn't a limit Brian wants (both ts + core off)
	"radix": "off", // don't require the parseInt radix argument
	"no-fallthrough": "off", // uses intentional switch fall-through as a pattern (see hyperformula.ts) — don't want to annotate every case
	"no-param-reassign": "off", // reassigning parameters is fine (e.g. `input = input.replace(...)`)
	"unused-imports/no-unused-vars": "off", // don't nag on unused variables (unused-imports/no-unused-imports stays on, so unused imports still auto-remove)
	"no-control-regex": "off", // intentional control characters in regexes are fine
	"no-await-in-loop": "off", // sequential awaits in a loop are often intentional (order/rate), not always a Promise.all case
	"no-bitwise": "off", // bitwise operators are fine — Brian uses them deliberately (game math, bit flags, bitecs)
	"antfu/if-newline": "off", // forces a newline after `if (cond)` for non-block bodies — conflicts with Brian's beside one-liners AND with style/nonblock-statement-body-position:beside (the two oscillate, producing broken half-fixed saves)
	"ts/no-shadow": "off", // intentional shadowing is fine (e.g. resolve/reject in a Promise executor, reused callback params); the option that might've trimmed it (ignoreFunctionTypeParameterNameValueShadow) is already the default. (core no-shadow is already off everywhere — antfu-off on JS, superseded off on TS)
	"arrow-body-style": "off", // has no "allow both" mode (only always/as-needed/never); "as-needed" collapses block-body arrows to concise. Off so a deliberate `(row) => { return … }` (e.g. forced into an arrow by `this` but wanted on its own line) is left alone
	"no-underscore-dangle": "off", // can't distinguish leading vs trailing (its only unique effect here is banning the LEADING `_` Brian wants). ts/naming-convention already does exactly what he wants: leadingUnderscore allowed, trailing forbidden via camelCase format-fail
	"ts/consistent-return": "off", // inconsistent returns (value in some branches, nothing in others) are fine
	"consistent-return": "off",
	"ts/prefer-readonly-parameter-types": "off", // readonly-everywhere isn't Brian's style; `treatMethodsAsReadonly` only cut 178→171 (his params are mutable data, not method-bearing types)
	"prefer-template": "off", // use both string concatenation and template literals — don't force one
	"no-else-return": "off", // keep `else` blocks even when the `if` returns — don't strip them
	"ts/promise-function-async": "off", // don't auto-add `async` to functions that return a promise
	// dot vs bracket is INTENT: obj["key"] = "not sure the key exists", obj.key = "confident it's there". A linter
	// can't read that confidence — tried `allowIndexSignaturePropertyAccess` and it helped 0 of 146 (every hedge is
	// on a statically-KNOWN key, not an index signature). So both variants off.
	"ts/dot-notation": "off",
	"dot-notation": "off",
	"ts/strict-void-return": "off", // mostly benign "returned a value that's ignored" idioms; the one real case (async fn in void context) is already covered by ts/no-misused-promises
	// require `strictNullChecks` (off in tsconfig) to function — each emits "requires strictNullChecks" and can't
	// work reliably without it, so they're just noise here. RE-ENABLE these if strictNullChecks is ever turned on:
	"ts/strict-boolean-expressions": "off",
	"ts/no-unnecessary-condition": "off",
	"ts/no-unnecessary-boolean-literal-compare": "off",
	"ts/no-useless-default-assignment": "off",
	"ts/prefer-nullish-coalescing": "off",
	// Neither leaves a sentence with elements in it alone, and no option of theirs does.
	"style/jsx-one-expression-per-line": "off", // its fix drops the space before an element: "signed in by {method}" was saved as "signed in bygithub". It writes the space back as `{" "}` in a second fix that touches the first, and ESLint applies only one of two that touch
	"style/jsx-newline": "off" // puts a blank line in the middle of a sentence that wraps, and undoes its own fix, so a save never settles
};

// stupid = rules that were NEVER going to be useful — pure noise that only fired because we turned on
// literally everything (the maximal `all` catalogs). Not a considered trade-off like `disabled`; nobody sane
// enables these. Separated out so `disabled` stays a list of DELIBERATE calls on legitimate rules.
const stupid = {
	"ts/no-magic-numbers": "off", // flags every literal number — indexes, status codes, tiny constants
	"no-ternary": "off", // bans all ternaries
	"no-undefined": "off", // bans the `undefined` literal
	"no-negated-condition": "off", // bans negated if/else
	"func-names": "off", // demands names on function expressions
	"prefer-arrow-callback": "off", // force-rewrites callbacks to arrows
	"max-classes-per-file": "off", // arbitrary one-class-per-file
	"prefer-named-capture-group": "off", // named groups on every regex
	"style/wrap-regex": "off", // wrap regex literals in parens
	"regexp/sort-flags": "off", // alphabetize regex flags
	// comment pedantry — ALL off by design; ESLint touches no comments anywhere
	"capitalized-comments": "off", // force-capitalize the first letter
	"no-warning-comments": "off", // bans TODO/FIXME
	"no-inline-comments": "off", // bans same-line comments
	"style/spaced-comment": "off", // space after // or /*
	"style/line-comment-position": "off", // where comments may sit
	"style/lines-around-comment": "off", // blank lines around comments
	"style/multiline-comment-style": "off", // reflow //-runs into /* */
	"jsdoc/multiline-blocks": "off", // /** and */ onto their own lines
	"style/newline-per-chained-call": "off" // force method chains onto separate lines
};

// --- logger/span-names: a span's name is where it is, then one word for what it does, so a move can't leave it
//     stale. `--fix` writes the place; the word, the name's last part, is kept. ---

const roots = new Map<string, string>();

/** The repository holding `directory`: the nearest folder at or above it with `.git`, else `cwd`. Not the nearest
 *  package.json: a VS Code extension's folder has one of its own. */
function repositoryRoot(directory: string, cwd: string): string {
	const known = roots.get(directory);

	if (known !== undefined) {
		return known;
	}

	const parent = path.dirname(directory);
	let root = directory;

	if (!existsSync(path.join(directory, ".git"))) {
		root = parent === directory
			? cwd
			: repositoryRoot(parent, cwd);
	}

	roots.set(directory, root);

	return root;
}

/** `packages/editor/extensions/history/ledger.ts` → `editor.extensions.history.ledger`: the path from the
 *  repository's root, without a leading `packages/`, any `src/` or the extension; a file named `index`, `extension`
 *  or after its folder drops out. */
function spanPrefix(file: string, cwd: string): string {
	const folders = path.relative(repositoryRoot(path.dirname(file), cwd), path.dirname(file)).split(path.sep).filter((folder) => folder !== "" && folder !== "src");
	const name = path.basename(file, path.extname(file));

	if (folders[0] === "packages") {
		folders.shift();
	}

	return [
		...folders,
		...name === "index" || name === "extension" || name === folders.at(-1)
			? []
			: [name]
	].join(".");
}

/** A span name's last part: what it does. */
function operationOf(name: string): string {
	return name.slice(name.lastIndexOf(".") + 1);
}

/** Whether `text` starts a span's name in its place: a whole name is the place and a word; a name built on (`+`, or a
 *  template's `${…}`) is the place and the start of its word. */
function fitsPlace(text: string, head: string, whole: boolean): boolean {
	return text.startsWith(head) && !text.slice(head.length).includes(".") && (!whole || text.length > head.length);
}

type Expression = Rule.Node & { "type": string };

/** A logger call's name — `span`'s first argument, `continueSpan`'s second — and its first piece, the left end of a
 *  `+` chain. Undefined for any other call. */
function nameOf(call: Rule.Node): { "name": Expression; "first": Expression } | undefined {
	if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.computed || call.callee.property.type !== "Identifier") {
		return undefined;
	}

	const name = call.arguments[({ "span": 0, "continueSpan": 1 } as Record<string, number>)[call.callee.property.name] ?? -1] as Expression | undefined;
	let first = name;

	while (first?.type === "BinaryExpression" && first.operator === "+") {
		first = first.left as Expression;
	}

	return name === undefined || first === undefined
		? undefined
		: { "name": name, "first": first };
}

/** The text a name opens with: a string's, or a template's up to its first `${`. Undefined for a value. */
function openingText(first: Expression): string | undefined {
	if (first.type === "Literal") {
		return typeof first.value === "string"
			? first.value
			: undefined;
	}

	return first.type === "TemplateLiteral"
		? first.quasis[0]?.value.raw ?? ""
		: undefined;
}

const spanNames: Rule.RuleModule = {
	"meta": {
		"type": "suggestion",
		"fixable": "code",
		"schema": [],
		"messages": { "place": "A span's name is where it is, then one word for what it does: \"{{head}}…\"." }
	},
	"create": function(context) {
		const prefix = spanPrefix(context.physicalFilename, context.cwd);
		const head = prefix === ""
			? ""
			: prefix + ".";

		return {
			// eslint-disable-next-line ts/naming-convention -- ESLint calls a visitor by its AST node type.
			"CallExpression": function(call) {
				const found = nameOf(call);

				if (found === undefined) {
					return;
				}

				const { name, first } = found;
				const text = openingText(first);
				// Fixed when the word can be kept; a whole name with no word after its last dot is only reported.
				const report = (fix: Rule.ReportFixer | null): void => {
					context.report({
						"node": name,
						"messageId": "place",
						"data": { "head": head },
						"fix": fix
					});
				};

				if (text === undefined) {
					// A name read from a value: the place goes in front of it.
					if (first.type === "Identifier" || first.type === "MemberExpression" || first.type === "CallExpression") {
						report((fixer) => fixer.insertTextBefore(name, JSON.stringify(head) + " + "));
					}

					return;
				}

				const whole = first === name && (first.type === "Literal" || (first.type === "TemplateLiteral" && first.expressions.length === 0));

				if (fitsPlace(text, head, whole)) {
					return;
				}

				const word = head + operationOf(text);
				const start = (first.range?.[0] ?? 0) + 1;

				if (whole && operationOf(text) === "") {
					report(null);
				} else if (first.type === "Literal") {
					report((fixer) => fixer.replaceText(first, JSON.stringify(word)));
				} else {
					report((fixer) => fixer.replaceTextRange([start, start + text.length], word));
				}
			}
		};
	}
};

/**
 * Brian's shared ESLint config, generated live:
 *   - antfu is the BASE, composed as-is — all its plugins, decisions and file-scoping come along
 *     untouched (unicorn / perfectionist / node / import / jsdoc / yaml / jsonc / markdown / toml), plus
 *     Brian's style pinned (tabs / double quotes / semicolons) and type-aware rules on.
 *   - Then we FILL the maximalist base antfu curates away — EVERYTHING-ON: `js.configs.all` +
 *     `tseslint.configs.all` + `@stylistic` ALL — restoring every rule they turn on that antfu leaves
 *     UNSET. antfu's own enables/disables win (we skip anything antfu already decided), so this refills
 *     the ~150 core+ts+stylistic rules antfu is silent on. No native plugins registered: the rules apply
 *     under antfu's own `ts/` + `style/` prefixes (the `all` catalogs are read only for their ids).
 *   - A SEVERITY pass: every auto-fixable rule → `warn` (silently fixed on save, hidden in the IDE via
 *     `eslint.quiet`), every non-fixable rule → `error` (a human must act). error/warn encodes "do I have
 *     to touch this?", derived from `meta.fixable` — no hand-maintained severity list.
 *   - Then Brian's L4 buckets — where the famously-unlivable `all` rules (no-magic-numbers,
 *     prefer-readonly-parameter-types, no-ternary, no-undefined, …) get triaged into `disabled`. L4 is
 *     authoritative: it runs after the severity pass, so anything pinned here keeps its given severity.
 * Bumping @antfu/eslint-config re-derives everything automatically — nothing to maintain but L4.
 *
 *   // eslint.config.js (downstream)
 *   import config from "@brianjenkins94/util/eslint";
 *   export default [...config, { ignores: ["dist/**"] }];
 */
const configs = await antfu({
	"typescript": { "tsconfigPath": "tsconfig.json" },
	"stylistic": { "indent": "tab", "quotes": "double", "semi": true }
}).toConfigs();

// What antfu already decided (enabled OR disabled) + its registered plugin catalogs (for the @stylistic
// ALL list and to guard the ts/ refill against version skew — only refill rules antfu's plugins actually ship).
const antfuRules: Record<string, unknown> = {};
const plugins: Record<string, { "rules"?: Record<string, { "meta"?: { "deprecated"?: unknown; "fixable"?: unknown } }> }> = {};
let stylePlugin: { "rules"?: Record<string, unknown> } | undefined;
let tsPlugin: { "rules"?: Record<string, unknown> } | undefined;

for (const config of configs) {
	Object.assign(antfuRules, config.rules ?? {});
	Object.assign(plugins, config.plugins ?? {});
	stylePlugin ??= config.plugins?.["style"] as typeof stylePlugin;
	tsPlugin ??= config.plugins?.["ts"] as typeof tsPlugin;
}

// The maximalist "everything on" target, keyed by antfu's rule ids (core stays; @typescript-eslint/* → ts/*;
// every @stylistic rule → style/*). Later sources override earlier, matching how the base configs layer.
const want: Record<string, unknown> = {};

for (const [id, value] of Object.entries(js.configs.all?.rules ?? {})) {
	want[id] = value;
}

for (const config of tseslint.configs.all) {
	for (const [id, value] of Object.entries(config.rules ?? {})) {
		want[id.startsWith("@typescript-eslint/")
			? `ts/${id.slice(19)}`
			: id] = value;
	}
}

for (const rule of Object.keys(stylePlugin?.rules ?? {})) {
	want[`style/${rule}`] ??= "error";
}

function isOff(value: unknown): boolean {
	const level = Array.isArray(value)
		? value[0]
		: value;

	return level === "off" || level === 0;
}

// Refill only what antfu leaves unset. Split by scope: type-aware ts/* → TS files only (they error on
// plain JS, which antfu type-checks off there); core + style → all code.
const tsFill: Record<string, unknown> = {};
const srcFill: Record<string, unknown> = {};

for (const [id, value] of Object.entries(want)) {
	// skip antfu's own decisions, disabled defaults, and RETIRED rules (e.g. @stylistic jsx-indent)
	const skipped = id in antfuRules || isOff(value) || isDeprecated(id);

	if (!skipped && id.startsWith("ts/")) {
		if (tsPlugin?.rules?.[id.slice(3)] !== undefined) {
			tsFill[id] = value;
		}
	} else if (!skipped) {
		srcFill[id] = value;
	}
}

// typescript-eslint EXTENSION rules supersede their core namesakes: wherever a `ts/*` rule is enabled (by
// antfu OR our refill), the identically-named core rule must be OFF on TS files — else both fire (double
// reports) and some core versions misfire on TS syntax. tseslint's own presets pair every extension enable
// with a base-off correctly; the collision is emergent from the MERGE — antfu may enable a CORE rule and
// skip its ts twin (fine alone), then our `all` refill adds the ts twin (antfu was silent on it), lighting
// both. So we reconcile the two sources here rather than assume either covered it.
const coreNames = new Set(Object.keys(js.configs.all?.rules ?? {}));
const supersede: Record<string, "off"> = {};

for (const rule of Object.keys(tsPlugin?.rules ?? {})) {
	const tsId = `ts/${rule}`;

	if (coreNames.has(rule) && ((tsId in antfuRules && !isOff(antfuRules[tsId])) || tsId in tsFill)) {
		supersede[rule] = "off";
	}
}

// Severity policy: any rule ESLint can auto-fix becomes a WARNING — silently fixed on save + hidden in the
// IDE via `eslint.quiet`, so it never squiggles; everything else stays an ERROR a human must act on. Driven
// off each rule's `meta.fixable` (the exact, automated form of antfu's `style/*`/`*-indent` IDE glob list).
// Applied to antfu + our fills, preserving each rule's options and file-scoping; L4 comes AFTER and wins, so
// a rule Brian pins in L4 keeps whatever severity he gave it.
function ruleMeta(id: string): { "deprecated"?: unknown; "fixable"?: unknown } | undefined {
	const slash = id.indexOf("/");

	if (slash === -1) {
		// eslint-disable-next-line ts/no-deprecated -- `builtinRules` (use-at-your-own-risk) is the only build-time source of core-rule metadata
		return builtinRules.get(id)?.meta;
	}

	return plugins[id.slice(0, slash)]?.rules?.[id.slice(slash + 1)]?.meta;
}

function fixable(id: string): boolean {
	return ruleMeta(id)?.fixable !== undefined;
}

function isDeprecated(id: string): boolean {
	return Boolean(ruleMeta(id)?.deprecated);
}

function hushFixable<T extends { "rules"?: Record<string, unknown> }>(block: T): T {
	if (block.rules === undefined) {
		return block;
	}

	const rules: Record<string, unknown> = {};

	for (const [id, value] of Object.entries(block.rules)) {
		const level = Array.isArray(value)
			? value[0]
			: value;
		const enabled = level !== "off" && level !== 0;

		if (!enabled || !fixable(id)) {
			rules[id] = value;
		} else if (Array.isArray(value)) {
			rules[id] = [
				"warn",
				...value.slice(1)
			];
		} else {
			rules[id] = "warn";
		}
	}

	return { ...block, "rules": rules };
}

// antfu sets `style/indent` with `ignoreComments: false`, which is what re-mangles comment indentation inside
// switches / broken method chains on --fix. Flip it to true (live, keeping antfu's other indent options) so
// comment placement is left to the author and never auto-moved.
function ignoreIndentComments<T extends { "rules"?: Record<string, unknown> }>(block: T): T {
	const indent = block.rules?.["style/indent"];

	if (!Array.isArray(indent)) {
		return block;
	}

	const options = typeof indent[2] === "object" && indent[2] !== null
		? { ...(indent[2] as Record<string, unknown>), "ignoreComments": true }
		: { "ignoreComments": true };

	return {
		...block,
		"rules": {
			...block.rules,
			"style/indent": [indent[0], indent[1], options]
		}
	};
}

// perfectionist/sort-imports hoists imports (esp. split-out `import type`s) ABOVE a file-level doc comment that
// touches the first import — burying the header between import groups on --fix. partitionByComment:true treats
// comments as sort boundaries, so the leading comment stays put (and comment-grouped imports don't cross-sort).
// Merged live into antfu's perfectionist options (keeps groups/order/type/newlines).
function partitionImportsByComment<T extends { "rules"?: Record<string, unknown> }>(block: T): T {
	const rule = block.rules?.["perfectionist/sort-imports"];

	if (!Array.isArray(rule)) {
		return block;
	}

	const options = typeof rule[1] === "object" && rule[1] !== null
		? { ...(rule[1] as Record<string, unknown>), "partitionByComment": true }
		: { "partitionByComment": true };

	return {
		...block,
		"rules": {
			...block.rules,
			"perfectionist/sort-imports": [rule[0], options]
		}
	};
}

// A disabled rule must be turned off wherever it's currently ENABLED — else the "off" either misses the rule
// (wrong file scope, e.g. jsonc/* only runs on JSON) or errors ("plugin not found" on files where the plugin
// isn't registered). So for each disable, gather the file globs of every block that turns it on (antfu's own
// blocks, narrowly-scoped as they are, plus our GLOB_SRC/GLOB_TS fills) and emit the "off" under exactly those.
function enablingFiles(id: string): unknown[] | null {
	const files: unknown[] = [];

	for (const config of configs) {
		const value = config.rules?.[id];

		if (value !== undefined && !isOff(value)) {
			if (config.files === undefined) {
				return null; // antfu enables it in a GLOBAL (unscoped) block → the disable must be global too (else it misses non-code files like tsconfig.json)
			}

			files.push(...(config.files as unknown[]));
		}
	}

	if (id in srcFill) {
		files.push(GLOB_SRC);
	}

	if (id in tsFill) {
		files.push(GLOB_TS, GLOB_TSX);
	}

	return files.length > 0
		? files
		: [GLOB_SRC];
}

const disabledBlocks = Object.entries({
	...disabled,
	...stupid
}).map(([id, value]) => {
	const files = enablingFiles(id);

	return files === null
		? {
				"rules": { [id]: value }
			}
		: {
				"files": files,
				"rules": { [id]: value }
			};
});

// Brian writes JSON-in-YAML (flow `{ }`/`[ ]`, quoted, inner-spaced) — configure the yaml plugin to ENFORCE
// that style instead of fighting it: flip each rule to the opposite of its default so his code is compliant.
const yamlFiles: unknown[] = [];

for (const config of configs) {
	if (config.files !== undefined && Object.keys(config.rules ?? {}).some((id) => id.startsWith("yaml/"))) {
		for (const file of config.files as unknown[]) {
			if (!yamlFiles.includes(file)) {
				yamlFiles.push(file);
			}
		}
	}
}

const yamlRules = {
	"yaml/indent": ["warn", 2], // 2-space YAML indentation (no tabs — pairs with yaml/no-tab-indent), like jsonc/indent for JSON
	"yaml/plain-scalar": ["warn", "never"], // require quotes, not plain scalars
	"yaml/block-mapping": ["warn", "never"], // require flow `{ }`, not block mappings
	"yaml/block-sequence": ["warn", "never"], // require flow `[ ]`, not block sequences
	"yaml/flow-mapping-curly-spacing": ["warn", "always"], // Brian writes `{ "a": 1 }` WITH inner spaces
	"yaml/flow-sequence-bracket-newline": ["warn", "consistent"],
	"yaml/spaced-comment": "off" // comments hands-off, like everywhere else
};

// JSON/JSONC: Brian wants CONSISTENT indent but not tabs (antfu inherits the global `tab` → forces tabs on
// JSON, where his files are a 2/4-space mix). Pin to 2 spaces (the JSON/package.json convention). Scoped to
// wherever antfu runs jsonc/indent.
const jsoncFiles: unknown[] = [];

for (const config of configs) {
	if (config.files !== undefined && config.rules?.["jsonc/indent"] !== undefined) {
		for (const file of config.files as unknown[]) {
			if (!jsoncFiles.includes(file)) {
				jsoncFiles.push(file);
			}
		}
	}
}

const L4 = {
	...errors,
	...warnings,
	...downgrades,
	...unsure
};
const l4For = (ts: boolean) => Object.fromEntries(Object.entries(L4).filter(([id]) => id.startsWith("ts/") === ts));

// squelched: severity-only blocks AFTER L4 so ESLint's flat-config merge keeps each rule's options and just
// drops it to warn (temporary CI-green tech debt — see the `squelched` map). Split by ts/ like L4.
const squelchFor = (ts: boolean) => Object.fromEntries(Object.entries(squelched).filter(([id]) => id.startsWith("ts/") === ts));

// CSS, in ESLint's own CSS language (@eslint/css), so a consumer's util-lint checks its stylesheets as it does its
// code: the plugin's recommended rules, with the severity pass's meaning (an auto-fixable rule warns, any other
// errors). A consumer adds its own CSS rules in its config, for the same files. A value may read a variable the file
// doesn't declare: a stylesheet on a design system's tokens reads them from the system's own.
const CSS_FILES = ["**/*.css"];
const cssRules = {
	...Object.fromEntries(Object.keys(css.configs.recommended.rules).map((id) => [
		id,
		(css.rules[id.slice("css/".length) as keyof typeof css.rules]?.meta as { "fixable"?: unknown } | undefined)?.fixable === undefined
			? "error"
			: "warn"
	])),
	"css/no-invalid-properties": [
		"error",
		{ "allowUnknownVariables": true }
	]
};

/** A config with no `files` applies to every file, a stylesheet too, where JavaScript's rules can't run: so it leaves
 *  CSS out. (Not a global ignore — an object of `ignores` alone — which has to stay as it is.) A consumer's own
 *  file-less objects need `files` for the same reason. */
function leaveCssOut<T extends { "files"?: unknown; "ignores"?: string[] }>(config: T): T {
	const globalIgnore = Object.keys(config).every((key) => key === "ignores" || key === "name");

	return config.files !== undefined || globalIgnore
		? config
		: {
				...config,
				"ignores": [
					...config.ignores ?? [],
					...CSS_FILES
				]
			};
}

export default [
	...configs.map(hushFixable).map(ignoreIndentComments).map(partitionImportsByComment).map(leaveCssOut),
	hushFixable({
		"files": [GLOB_SRC],
		"rules": srcFill
	}),
	hushFixable({
		"files": [GLOB_TS, GLOB_TSX],
		"rules": tsFill
	}),
	{
		"files": [GLOB_TS, GLOB_TSX],
		"rules": supersede
	},
	// Brian's L4: type-aware ts/* rules → TS only; style/core/node/unicorn → ALL code, so .js files get his
	// preferences (comma-dangle:never, his newline rules, tabs…) instead of falling back to antfu's JS defaults.
	{
		"files": [GLOB_SRC],
		"rules": l4For(false)
	},
	{
		"files": [GLOB_TS, GLOB_TSX],
		"rules": l4For(true)
	},
	// squelched → warn (severity-only, options preserved): unblock CI now, fix + promote back later.
	{
		"files": [GLOB_SRC],
		"rules": squelchFor(false)
	},
	{
		"files": [GLOB_TS, GLOB_TSX],
		"rules": squelchFor(true)
	},
	...disabledBlocks,
	...(yamlFiles.length > 0
		? [
				{ "files": yamlFiles, "rules": yamlRules }
			]
		: []),
	...(jsoncFiles.length > 0
		? [
				{
					"files": jsoncFiles,
					"rules": {
						"jsonc/indent": ["warn", 2]
					}
				}
			]
		: []),
	{
		"files": CSS_FILES,
		"plugins": { "css": css },
		"language": "css/css",
		"rules": cssRules
	},
	// An error though it fixes itself: a moved file's names are wrong until fixed, and only an error stops CI.
	{
		"files": [GLOB_SRC],
		"plugins": {
			"logger": {
				"rules": { "span-names": spanNames }
			}
		},
		"rules": { "logger/span-names": "error" }
	}
];

// Run as itself (`npx tsx util/eslint.ts`): not isEntry, since ESLint's config loader can't resolve util's alias.
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
	// eslint-disable-next-line no-void -- Unlike isEntry, a build keeps this check, so a top-level await here would stay in the bundle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const { Linter } = await import("eslint");
		const root = repositoryRoot(import.meta.dirname, process.cwd());
		const linter = new Linter({ "cwd": root });
		const fixed = (file: string, code: string): string => linter.verifyAndFix(code, [
			{
				"files": ["**/*.ts", "**/*.tsx"],
				"plugins": {
					"logger": {
						"rules": { "span-names": spanNames }
					}
				},
				"rules": { "logger/span-names": "error" }
			}
		], path.join(root, file)).output;

		// The place from the path: a leading packages/ and any src/ out; index, extension and a folder's namesake drop.
		assert.equal(spanPrefix(path.join(root, "packages/editor/extensions/history/ledger.ts"), root), "editor.extensions.history.ledger");
		assert.equal(spanPrefix(path.join(root, "packages/editor/extensions/history/extension.ts"), root), "editor.extensions.history");
		assert.equal(spanPrefix(path.join(root, "packages/api/src/index.ts"), root), "api");
		assert.equal(spanPrefix(path.join(root, "packages/editor/shell/shell.tsx"), root), "editor.shell");

		// A bare word gets its place; a moved file's old place is replaced, its word kept; a fitting name stays.
		assert.equal(fixed("packages/editor/extensions/history/ledger.ts", "log.span(\"reach\");"), "log.span(\"editor.extensions.history.ledger.reach\");");
		assert.equal(fixed("packages/editor/extensions/history/ledger.ts", "log.span(\"editor.old.place.reach\", {});"), "log.span(\"editor.extensions.history.ledger.reach\", {});");
		assert.equal(fixed("packages/api/src/index.ts", "log.span(\"api.request\");"), "log.span(\"api.request\");");

		// continueSpan's name is its second argument.
		assert.equal(fixed("packages/editor/extensions/tsval/debug-worker.ts", "log.continueSpan(trace, \"step\");"), "log.continueSpan(trace, \"editor.extensions.tsval.debug-worker.step\");");

		// A built name keeps what follows its first piece; a template's head is fixed in place.
		assert.equal(fixed("packages/editor/extensions/tsval/debug-adapter.ts", "log.span(\"debug.\" + kind);"), "log.span(\"editor.extensions.tsval.debug-adapter.\" + kind);");
		// eslint-disable-next-line no-template-curly-in-string -- a template's source, as a string
		assert.equal(fixed("util/server.ts", "log.span(`${method} ${url}`);"), "log.span(`util.server.${method} ${url}`);");

		// A name read from a value gets its place in front.
		assert.equal(fixed("util/fido/index.ts", "log.span(summary);"), "log.span(\"util.fido.\" + summary);");
		assert.equal(fixed("util/server.ts", "log.span(request.method + \" \" + url);"), "log.span(\"util.server.\" + request.method + \" \" + url);");

		// Other calls named span, without a name, or with a number, are left alone.
		assert.equal(fixed("util/server.ts", "node.span(3); log.span(); span(\"x\");"), "node.span(3); log.span(); span(\"x\");");

		console.log("span-names: ok");
	})();
}
