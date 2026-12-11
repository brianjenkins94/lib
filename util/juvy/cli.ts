/**
 * juvy's `.cli()` portion — the CLI application layer (Node-only), kept out of the config core (`./index`)
 * so that core stays dependency-free and browser-safe.
 *
 * Architecture (from the cmd-ts↔juvy investigation): **juvy's `parseArgs` is THE parser** and juvy owns
 * routing + validation. cmd-ts is used ONLY as a swappable HELP RENDERER, via its public pluggable formatter
 * (`defaultHelpFormatter`), fed `CommandHelpData`/`SubcommandsHelpData` we DERIVE FROM THE JUVY SCHEMA. No
 * cmd-ts arg objects, no cmd-ts parser, no schema→cmd-ts translation. The formatter is LAZY-LOADED — pulled
 * in only to render `--help` — so a juvy CLI runs without cmd-ts installed unless help is actually requested.
 * And because that formatter is a two-method interface fed by plain data, it can later be swapped for a
 * ~40-line house formatter to drop cmd-ts entirely.
 *
 * Also carries `liftGlobals` (the ArmorCode getApiKey pattern). The old cmd-ts-native `aliases`/`group`
 * helpers are gone — juvy owns routing, so aliases are just a per-command name list matched during dispatch.
 */
import type { CommandHelpData, Example, HelpFormatter, SubcommandsHelpData } from "cmd-ts";
import type { Juvy } from "./index";
import { isEntry } from "@brianjenkins94/util/env";
import { HelpRequested, juvy } from "./index";

// ---------------------------------------------------------------------------------------------------------
// Descriptors — plain data (NOT cmd-ts commands)
// ---------------------------------------------------------------------------------------------------------

export interface JuvyCommand {
	"kind": "command";
	"name": string;
	"description"?: string;
	"aliases": string[];
	"config"?: Juvy;
	"examples"?: Example[];
	"handler": (config: Juvy) => unknown;
}

export interface JuvyApp {
	"kind": "subcommands";
	"name": string;
	"description"?: string;
	"aliases": string[];
	"commands": (JuvyCommand | JuvyApp)[];
}

/** A leaf command. Its flags/positionals come from `config`'s schema; env + validation stay juvy's. */
export function command(options: { "name": string; "description"?: string; "config"?: Juvy; "aliases"?: string[]; "examples"?: Example[]; "handler": (config: Juvy) => unknown }): JuvyCommand {
	return {
		"kind": "command",
		"name": options.name,
		"description": options.description,
		"aliases": options.aliases ?? [],
		"config": options.config,
		"examples": options.examples,
		"handler": options.handler
	};
}

/** A group of sub-commands (may nest). Aliases live on each child command, matched during dispatch. */
export function subcommands(options: { "name": string; "description"?: string; "aliases"?: string[]; "commands": (JuvyCommand | JuvyApp)[] }): JuvyApp {
	return {
		"kind": "subcommands",
		"name": options.name,
		"description": options.description,
		"aliases": options.aliases ?? [],
		"commands": options.commands
	};
}

// ---------------------------------------------------------------------------------------------------------
// Help rendering — cmd-ts's public formatter, fed data derived from the juvy schema
// ---------------------------------------------------------------------------------------------------------

function helpTopicsFor(config: Juvy | undefined): CommandHelpData["helpTopics"] {
	const topics: CommandHelpData["helpTopics"] = [];

	for (const spec of config?.getArgSpecs() ?? []) {
		let category = "options";

		if (spec.positional) {
			category = "arguments";
		} else if (spec.type === "boolean") {
			category = "flags";
		}

		let usage: string;

		if (spec.positional === "rest") {
			usage = `<${spec.flag}...>`;
		} else if (spec.positional) {
			usage = `<${spec.flag}>`;
		} else {
			usage = [
				`--${spec.flag}`,
				...(spec.short !== undefined
					? [`-${spec.short}`]
					: [])
			].join(", ") + (spec.type === "boolean"
				? ""
				: " <value>");
		}

		const fallback = config?.default(spec.path);

		topics.push({
			"category": category,
			"usage": usage,
			"description": spec.doc ?? "",
			"defaults": fallback !== undefined && fallback !== ""
				? [
						String(fallback)
					]
				: []
		});
	}

	topics.push({
		"category": "flags",
		"usage": "--help, -h",
		"description": "show help",
		"defaults": []
	});

	return topics;
}

// The formatter's second arg is a ParseContext (not exported from cmd-ts's index); for pure help rendering
// a minimal one suffices, typed through `HelpFormatter` rather than deep-importing an internal type.
function helpContext(path: string[]): Parameters<HelpFormatter["formatCommand"]>[1] {
	return {
		"nodes": [],
		"visitedNodes": new Set(),
		"hotPath": path
	};
}

async function renderCommandHelp(node: JuvyCommand, path: string[]): Promise<string> {
	const { defaultHelpFormatter } = await import("cmd-ts"); // lazy — cmd-ts is needed ONLY to render help
	const data: CommandHelpData = {
		"name": node.name,
		"path": path,
		"description": node.description,
		...(node.aliases.length > 0
			? { "aliases": node.aliases }
			: {}),
		"helpTopics": helpTopicsFor(node.config),
		...(node.examples !== undefined
			? { "examples": node.examples }
			: {})
	};

	return defaultHelpFormatter.formatCommand(data, helpContext(path));
}

async function renderSubcommandsHelp(node: JuvyApp, path: string[]): Promise<string> {
	const { defaultHelpFormatter } = await import("cmd-ts"); // lazy — cmd-ts is needed ONLY to render help
	const data: SubcommandsHelpData = {
		"name": node.name,
		"path": path,
		"description": node.description,
		"commands": node.commands.map((child) => ({
			"name": child.name,
			"description": child.description,
			...(child.aliases.length > 0
				? { "aliases": child.aliases }
				: {}),
			"helpTopics": child.kind === "command"
				? helpTopicsFor(child.config)
				: []
		}))
	};

	return defaultHelpFormatter.formatSubcommands(data, helpContext(path));
}

// ---------------------------------------------------------------------------------------------------------
// Routing — owned by juvy (trivial first-token dispatch + a dep-free "did you mean")
// ---------------------------------------------------------------------------------------------------------

function findCommand(node: JuvyApp, token: string): JuvyCommand | JuvyApp | undefined {
	return node.commands.find((child) => child.name === token || child.aliases.includes(token));
}

function editDistance(left: string, right: string): number {
	const dp: number[][] = Array.from({ "length": left.length + 1 }, (_, row) => [
		row,
		...Array.from({ "length": right.length }, () => 0)
	]);

	for (let column = 0; column <= right.length; column++) {
		dp[0][column] = column;
	}

	for (let row = 1; row <= left.length; row++) {
		for (let column = 1; column <= right.length; column++) {
			dp[row][column] = left[row - 1] === right[column - 1]
				? dp[row - 1][column - 1]
				: 1 + Math.min(dp[row - 1][column], dp[row][column - 1], dp[row - 1][column - 1]);
		}
	}

	return dp[left.length][right.length];
}

function didYouMean(token: string, node: JuvyApp): string {
	let best: string | undefined;
	let bestDistance = 3; // suggest only within edit distance 2

	for (const name of node.commands.flatMap((child) => [child.name, ...child.aliases])) {
		const distance = editDistance(token, name);

		if (distance < bestDistance) {
			bestDistance = distance;
			best = name;
		}
	}

	return best !== undefined
		? ` Did you mean '${best}'?`
		: "";
}

const HELP_FLAGS = new Set(["--help", "-h"]);

/** What `run` writes to and exits through: a process — the real one, unless it's given another shaped like these parts
 *  of one (a shell that isn't a process, a test). */
export interface RunProcess {
	"stdout": RunStream;
	"stderr": RunStream;
	"exitCode"?: number | string | null;
	"exit": (code?: number | string | null) => unknown;
}

/** Where `run` writes: a Node stream (its `write` calls back once what was queued before is written), or anything that
 *  writes at once. */
interface RunStream { "write": (text: string, callback?: () => void) => unknown; "writableLength"?: number }

/** Once everything written to `stream` so far is out: a pipe's writes are asynchronous, and exiting before them cuts the
 *  output off (at the pipe's 64 KB). Only a Node stream queues (`writableLength`); anything else wrote at once. */
async function flushed(stream: RunStream): Promise<void> {
	if (stream.writableLength !== undefined) {
		await new Promise<void>((resolve) => {
			stream.write("", resolve);
		});
	}
}

async function dispatch(node: JuvyCommand | JuvyApp, argv: string[], path: string[], proc: RunProcess): Promise<void> {
	if (node.kind === "subcommands") {
		const [token] = argv;

		if (token === undefined || HELP_FLAGS.has(token)) {
			proc.stdout.write(await renderSubcommandsHelp(node, path) + "\n");

			return;
		}

		const match = findCommand(node, token);

		if (match === undefined) {
			proc.stderr.write(`error: unknown ${node.name} command '${token}'.${didYouMean(token, node)}\n\n` + await renderSubcommandsHelp(node, path) + "\n");
			// eslint-disable-next-line require-atomic-updates -- Nothing else sets this run's exit code while it renders help.
			proc.exitCode = 1;

			return;
		}

		return dispatch(match, argv.slice(1), [...path, match.name], proc);
	}

	// leaf command: juvy owns parsing (flags + positionals) and validation. `--help` is asked of the parse, so a command
	// that stops at its first positional (`stopEarly`) leaves a `--help` after it to what it runs.
	if (node.config !== undefined) {
		try {
			await node.config.parse(argv);
		} catch (error) {
			if (error instanceof HelpRequested) {
				proc.stdout.write(await renderCommandHelp(node, path) + "\n");

				return;
			}

			throw error;
		}

		node.config.validate();
	} else if (argv.some((argument) => HELP_FLAGS.has(argument))) {
		proc.stdout.write(await renderCommandHelp(node, path) + "\n");

		return;
	}

	await node.handler(node.config);
}

// ---------------------------------------------------------------------------------------------------------
// run — routing + lifecycle
// ---------------------------------------------------------------------------------------------------------

export interface RunOptions {
	"argv"?: string[];
	"onError"?: (error: unknown) => void | Promise<void>;
	"onExit"?: () => void;
	"signals"?: NodeJS.Signals[];
	"exit"?: boolean;
	/** Where it writes and how it exits: the process, by default. */
	"process"?: RunProcess;
}

/** Route argv through the app (juvy parses + validates), with lifecycle scaffolding (signals + graceful exit). */
export async function run(app: JuvyCommand | JuvyApp, options: RunOptions = {}): Promise<void> {
	const { argv = process.argv.slice(2), onError, onExit, signals = ["SIGINT", "SIGUSR1", "SIGUSR2"], exit = true, "process": proc = process } = options;

	if (onExit !== undefined) {
		for (const signal of [...signals, "exit" as NodeJS.Signals]) {
			process.on(signal, onExit);
		}
	}

	try {
		await dispatch(app, argv, [app.name], proc);
	} catch (error) {
		if (onError !== undefined) {
			await onError(error);
		} else {
			proc.stderr.write((error instanceof Error
				? error.message
				: String(error)) + "\n");
		}

		proc.exitCode = 1;
	}

	if (exit) {
		await Promise.all([
			flushed(proc.stdout),
			flushed(proc.stderr)
		]);
		proc.exit(proc.exitCode ?? 0);
	}
}

// ---------------------------------------------------------------------------------------------------------
// liftGlobals — pull ambient flags out of argv before dispatch (the ArmorCode getApiKey pattern)
// ---------------------------------------------------------------------------------------------------------

interface GlobalFlag {
	"long": string;            // the flag name without leading dashes
	"env"?: string;            // environment variable to fall back to
	"boolean"?: boolean;       // a valueless flag (presence → true)
}

/**
 * Lift ambient/global flags out of `argv` BEFORE dispatch, so they don't have to be redeclared on every
 * command (a value needed at module scope, before any handler). Supports `--flag value`, `--flag=value`,
 * valueless `--flag`, and an env fallback. Returns the collected values and a new argv with them removed.
 */
export function liftGlobals(argv: string[], specs: Record<string, GlobalFlag>): { "values": Record<string, string | boolean | undefined>; "argv": string[] } {
	const args = [...argv];
	const values: Record<string, string | boolean | undefined> = {};

	for (const [key, spec] of Object.entries(specs)) {
		if (spec.env !== undefined && process.env[spec.env] !== undefined) {
			values[key] = process.env[spec.env];
		}

		if (spec.boolean === true) {
			const index = args.indexOf("--" + spec.long);

			if (index >= 0) {
				values[key] = true;
				args.splice(index, 1);
			}
		} else {
			const pattern = new RegExp(`^--${spec.long}(?:=(.*))?$`, "u");
			const index = args.findIndex((argument) => pattern.test(argument));

			if (index >= 0) {
				const inline = pattern.exec(args[index])?.[1];

				if (inline !== undefined) {
					values[key] = inline;
					args.splice(index, 1);
				} else {
					values[key] = args[index + 1];
					args.splice(index, 2);
				}
			}
		}
	}

	return { "values": values, "argv": args };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// --- run, on a process of its own: what it writes and how it exits, never the real one's ---

	const ran = async (app: JuvyCommand | JuvyApp, argv: string[]): Promise<{ "out": string; "err": string; "exitCode": unknown }> => {
		const proc: RunProcess & { "out": string; "err": string } = {
			"out": "",
			"err": "",
			"stdout": {
				"write": (text: string) => { proc.out += text; }
			},
			"stderr": {
				"write": (text: string) => { proc.err += text; }
			},
			"exit": () => undefined
		};

		await run(app, { "argv": argv, "exit": false, "process": proc });

		return { "out": proc.out, "err": proc.err, "exitCode": proc.exitCode };
	};

	let greeted = "";
	const app = subcommands({
		"name": "tool",
		"commands": [
			command({
				"name": "greet",
				"description": "Say hello.",
				"config": juvy({
					"name": { "format": String, "default": "world", "positional": true }
				}),
				"handler": (config) => { greeted = `hello ${config.get("name")}`; }
			})
		]
	});

	assert.deepEqual(await ran(app, ["greet", "you"]), { "out": "", "err": "", "exitCode": undefined });
	assert.equal(greeted, "hello you");

	const misspelled = await ran(app, ["gret"]);

	assert.equal(misspelled.exitCode, 1);
	assert.match(misspelled.err, /unknown tool command 'gret'\. Did you mean 'greet'\?/u);
	assert.match((await ran(app, ["greet", "--help"])).out, /Say hello\./u);

	const bad = await ran(app, ["greet", "--loud"]);

	assert.equal(bad.exitCode, 1);
	assert.match(bad.err, /Unknown option '--loud'/u);

	// --- with stopEarly, a --help after the first positional is the program's ---

	let passed: unknown;

	await ran(command({
		"name": "run",
		"config": juvy({
			"args": { "format": Array, "default": [], "positional": "rest" }
		}, { "stopEarly": true }),
		"handler": (config) => { passed = config.get("args"); }
	}), ["app.ts", "--help"]);
	assert.deepEqual(passed, ["app.ts", "--help"]);

	// --- it exits only once what was written is out: a pipe's writes finish later ---

	const order: string[] = [];
	const queued = (name: string): RunStream => ({
		"writableLength": 0,
		"write": (text, callback) => {
			setTimeout(() => {
				order.push(`${name} ${text === ""
					? "flushed"
					: "wrote"}`);
				callback?.();
			}, 5);
		}
	});
	const piped: RunProcess = {
		"stdout": queued("stdout"),
		"stderr": queued("stderr"),
		"exit": () => { order.push("exit"); }
	};

	await run(command({
		"name": "say",
		"config": juvy({}),
		"handler": () => { piped.stdout.write("a lot"); }
	}), { "argv": [], "process": piped });
	assert.deepEqual(order.slice(-1), ["exit"]);
	assert.ok(order.indexOf("stdout wrote") < order.indexOf("exit") && order.includes("stdout flushed") && order.includes("stderr flushed"));
}
