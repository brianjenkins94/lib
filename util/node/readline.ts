// Node 24's readline for input that comes a line at a time, as a program's stdin does in the editor: its lines, its
// questions and its cursor calls, answering as Node's do. What Node does with input a key at a time, on a terminal, is a
// stub until a run needs it: its line editor, history, completion and emitKeypressEvents.
import { EventEmitter, on } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { AbortError, isEntry, SymbolDispose, validateAbortSignal } from "./internal";

interface Input extends EventEmitter { "pause": () => unknown; "resume": () => unknown }

interface Output { "write": (text: string, callback?: () => void) => boolean; "isTTY"?: boolean; "columns"?: number }

interface InterfaceOptions { "input": Input; "output"?: Output | null; "terminal"?: boolean; "prompt"?: string; "crlfDelay"?: number; "signal"?: AbortSignal }

interface QuestionOptions { "signal"?: AbortSignal }

const CRLF_MS = 100;
const LINE_ENDING = /\r?\n|\r(?!\n)|\u2028|\u2029/u;

const promisified = Symbol.for("nodejs.util.promisify.custom");

function closed(): Error {
	return Object.assign(new Error("readline was closed"), { "code": "ERR_USE_AFTER_CLOSE" });
}

const aborted = (signal: AbortSignal): Error => new AbortError(undefined, { "cause": signal.reason });

export class Interface extends EventEmitter {
	public readonly input: Input;
	public readonly output: Output | null | undefined;
	public readonly terminal = false;
	public readonly crlfDelay: number;
	public closed = false;
	public paused = false;
	public line = "";
	public cursor = 0;
	public history: string[] = [];

	private readonly decoder = new StringDecoder("utf8");
	private query: string;
	private held = "";
	private returned = 0;
	private asked: { "answered": (answer: string) => void; "prompt": string } | undefined;
	private lines: AsyncIterableIterator<string> | undefined;

	public constructor(input: Input | InterfaceOptions, output?: Output, _completer?: unknown, terminal?: boolean) {
		super();

		const options = "input" in input
			? input
			: { "input": input, "output": output, "terminal": terminal };

		if (options.terminal ?? options.output?.isTTY === true) {
			throw new Error("Not yet implemented.");
		}

		this.input = options.input;
		this.output = options.output;
		this.query = options.prompt ?? "> ";
		this.crlfDelay = Math.max(CRLF_MS, options.crlfDelay ?? 0);

		const heard = (data: Uint8Array | string) => {
			this.take(data);
		};

		const failed = (error: unknown) => {
			this.emit("error", error);
		};

		const ended = () => {
			if (this.held !== "") {
				this.emit("line", this.held);
			}

			this.close();
		};

		this.input.on("data", heard);
		this.input.on("error", failed);
		this.input.on("end", ended);
		this.once("close", () => {
			this.input.off("data", heard);
			this.input.off("error", failed);
			this.input.off("end", ended);
		});

		const { signal } = options;

		if (signal !== undefined) {
			validateAbortSignal(signal, "options.signal");

			const stop = () => {
				this.close();
			};

			if (signal.aborted) {
				queueMicrotask(stop);
			} else {
				signal.addEventListener("abort", stop, { "once": true });
				this.once("close", () => {
					signal.removeEventListener("abort", stop);
				});
			}
		}

		this.input.resume();
	}

	public get columns(): number {
		return this.output?.columns ?? Infinity;
	}

	public getPrompt(): string {
		return this.query;
	}

	public setPrompt(prompt: string): void {
		this.query = prompt;
	}

	public prompt(_preserveCursor?: boolean): void {
		if (this.paused) {
			this.resume();
		}

		this.output?.write(this.query);
	}

	public question(query: string, options: QuestionOptions | ((answer: string) => void), callback?: (answer: string) => void): void {
		const { signal } = typeof options === "function"
			? {} as QuestionOptions
			: options ?? {};
		const answered = typeof options === "function"
			? options
			: callback;

		if (signal?.aborted === true || typeof answered !== "function") {
			return;
		}

		const cancel = () => {
			this.cancel();
		};

		signal?.addEventListener("abort", cancel, { "once": true });
		this.ask(query, function(answer) {
			signal?.removeEventListener("abort", cancel);
			answered(answer);
		});
	}

	public pause(): this | undefined {
		if (this.closed) {
			throw closed();
		}

		if (this.paused) {
			return undefined;
		}

		this.input.pause();
		this.paused = true;
		this.emit("pause");

		return this;
	}

	public resume(): this | undefined {
		if (this.closed) {
			throw closed();
		}

		if (!this.paused) {
			return undefined;
		}

		this.input.resume();
		this.paused = false;
		this.emit("resume");

		return this;
	}

	public write(data: Uint8Array | string): void {
		if (this.closed) {
			throw closed();
		}

		if (this.paused) {
			this.resume();
		}

		this.take(data);
	}

	public close(): void {
		if (this.closed) {
			return;
		}

		this.pause();
		this.closed = true;
		this.emit("close");
	}

	public getCursorPos(): { "rows": number; "cols": number } {
		return { "rows": 0, "cols": this.query.length };
	}

	public [Symbol.asyncIterator](): AsyncIterableIterator<string> {
		if (this.lines === undefined) {
			const events = on(this, "line", {
				"close": ["close"],
				"highWaterMark": 1024
			}) as AsyncIterableIterator<[string]>;
			const lineOf = ({ done, value }: IteratorResult<[string]>) => (done === true
				? { "done": true as const, "value": undefined }
				: { "done": false as const, "value": value[0] });

			this.lines = {
				"next": async () => lineOf(await events.next()),
				"return": async () => lineOf(await events.return()),
				"throw": async (error) => lineOf(await events.throw(error)),
				[Symbol.asyncIterator]: function() {
					return this as AsyncIterableIterator<string>;
				}
			};
		}

		return this.lines;
	}

	public [SymbolDispose as typeof Symbol.dispose](): void {
		this.close();
	}

	// (the next line answers it, and a second question asked meanwhile only shows the first again, as Node's does)
	protected ask(query: string, answered: (answer: string) => void): void {
		if (this.closed) {
			throw closed();
		}

		if (this.asked === undefined) {
			this.asked = { "answered": answered, "prompt": this.query };
			this.query = query;
		}

		this.prompt();
	}

	protected cancel(): void {
		if (this.asked !== undefined) {
			this.settle();
			this.output?.write("\r\n");
		}
	}

	private settle(): void {
		this.query = this.asked.prompt;
		this.asked = undefined;
	}

	private say(line: string): void {
		const { asked } = this;

		if (asked === undefined) {
			this.emit("line", line);
		} else {
			this.settle();
			asked.answered(line);
		}
	}

	private take(data: Uint8Array | string | undefined): void {
		if (data === undefined) {
			return;
		}

		let text = this.decoder.write(data);

		// (a \r\n split across two chunks is one ending)
		if (this.returned !== 0 && Date.now() - this.returned <= this.crlfDelay) {
			text = text.replace(/^\n/u, "");
			this.returned = 0;
		}

		if (text === "") {
			return;
		}

		const lines = (this.held + text).split(LINE_ENDING);

		this.held = lines.pop();

		if (lines.length > 0) {
			this.returned = text.endsWith("\r")
				? Date.now()
				: 0;
		}

		for (const line of lines) {
			this.say(line);
		}
	}
}

Reflect.set(Interface.prototype.question, promisified, async function(this: Interface, query: string, { signal }: QuestionOptions = {}) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted === true) {
			reject(aborted(signal));

			return;
		}

		signal?.addEventListener("abort", function() {
			reject(aborted(signal));
		}, { "once": true });
		this.question(query, { "signal": signal }, resolve);
	});
});

export function createInterface(input: Input | InterfaceOptions, output?: Output, completer?: unknown, terminal?: boolean): Interface {
	return new Interface(input, output, completer, terminal);
}

type Written = (() => void) | undefined;

const CLEAR_LINE = "\u001B[2K";
const CLEAR_TO_END = "\u001B[0K";
const CLEAR_TO_START = "\u001B[1K";
const CLEAR_DOWN = "\u001B[0J";

function cursorAt(x: number, y?: number): string {
	return typeof y === "number"
		? `\u001B[${String(y + 1)};${String(x + 1)}H`
		: `\u001B[${String(x + 1)}G`;
}

function moved(by: number, back: string, on: string): string {
	return by === 0
		? ""
		: `\u001B[${String(Math.abs(by))}${by < 0
			? back
			: on}`;
}

const cursorBy = (dx: number, dy: number): string => moved(dx, "D", "C") + moved(dy, "A", "B");

function cleared(direction: number): string {
	if (direction === 0) {
		return CLEAR_LINE;
	}

	return direction < 0
		? CLEAR_TO_START
		: CLEAR_TO_END;
}

// (nothing to write is told of all the same)
function put(stream: Output | null | undefined, text: string, written: Written): boolean {
	if (stream === null || stream === undefined || text === "") {
		if (written !== undefined) {
			queueMicrotask(written);
		}

		return true;
	}

	return stream.write(text, written);
}

export function cursorTo(stream: Output, x: number, y?: number | (() => void), written?: () => void): boolean {
	return typeof y === "function"
		? put(stream, cursorAt(x), y)
		: put(stream, cursorAt(x, y), written);
}

export function moveCursor(stream: Output, dx: number, dy: number, written?: () => void): boolean {
	return put(stream, cursorBy(dx, dy), written);
}

export function clearLine(stream: Output, direction: number, written?: () => void): boolean {
	return put(stream, cleared(direction), written);
}

export function clearScreenDown(stream: Output, written?: () => void): boolean {
	return put(stream, CLEAR_DOWN, written);
}

export function emitKeypressEvents(_stream: unknown, _interface?: Interface): void {
	throw new Error("Not yet implemented.");
}

class PromisesInterface extends Interface {
	// (readline's own takes a callback)
	public override async question(query: string, { signal }: QuestionOptions = {}): Promise<string> {
		return new Promise((resolve, reject) => {
			if (signal?.aborted === true) {
				reject(aborted(signal));

				return;
			}

			const abort = () => {
				this.cancel();
				reject(aborted(signal));
			};

			signal?.addEventListener("abort", abort, { "once": true });
			this.ask(query, function(answer) {
				signal?.removeEventListener("abort", abort);
				resolve(answer);
			});
		});
	}
}

// Its cursor calls, each written as it's made with autoCommit, or all at once by commit.
class Readline {
	private waiting: string[] = [];
	private readonly stream: Output;
	private readonly autoCommit: boolean;

	public constructor(stream: Output, { autoCommit = false }: { "autoCommit"?: boolean } = {}) {
		this.stream = stream;
		this.autoCommit = autoCommit;
	}

	public cursorTo(x: number, y?: number): this {
		return this.add(cursorAt(x, y));
	}

	public moveCursor(dx: number, dy: number): this {
		return this.add(cursorBy(dx, dy));
	}

	public clearLine(direction: number): this {
		return this.add(cleared(direction));
	}

	public clearScreenDown(): this {
		return this.add(CLEAR_DOWN);
	}

	public async commit(): Promise<void> {
		return new Promise((resolve) => {
			this.stream.write(this.waiting.splice(0).join(""), resolve);
		});
	}

	public rollback(): this {
		this.waiting = [];

		return this;
	}

	private add(text: string): this {
		if (this.autoCommit) {
			queueMicrotask(() => {
				this.stream.write(text);
			});
		} else {
			this.waiting.push(text);
		}

		return this;
	}
}

export const promises = {
	"Interface": PromisesInterface,
	"Readline": Readline,
	"createInterface": (input: Input | InterfaceOptions, output?: Output, completer?: unknown, terminal?: boolean): PromisesInterface => new PromisesInterface(input, output, completer, terminal)
};

export default {
	"Interface": Interface,
	"clearLine": clearLine,
	"clearScreenDown": clearScreenDown,
	"createInterface": createInterface,
	"cursorTo": cursorTo,
	"emitKeypressEvents": emitKeypressEvents,
	"moveCursor": moveCursor,
	"promises": promises
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const real = await import("node:readline");
	const { PassThrough } = await import("node:stream");
	const { promisify } = await import("node:util");
	const ours = {
		"createInterface": createInterface,
		"promises": promises,
		"clearLine": clearLine,
		"clearScreenDown": clearScreenDown,
		"cursorTo": cursorTo,
		"moveCursor": moveCursor
	} as unknown as typeof real;

	// What a program reads by it, and what it writes, is what Node's reads and writes of the same input.
	async function said(readline: typeof real): Promise<unknown[]> {
		const seen: unknown[] = [];
		const output = new PassThrough({ "encoding": "utf8" });
		const reading = (...chunks: (Uint8Array | string)[]) => {
			const input = new PassThrough();

			setImmediate(function() {
				for (const chunk of chunks) {
					input.write(chunk);
				}

				input.end();
			});

			return input;
		};

		// Lines, however they end and wherever a chunk is cut, a character's bytes too, and the last without an ending.
		const accent = new TextEncoder().encode("é\n");

		for await (const line of readline.createInterface({
			"input": reading("a\nb", "c\r", "\nd\r\n\ne\r", "f\n", accent.slice(0, 1), accent.slice(1), "last"),
			"crlfDelay": Infinity
		})) {
			seen.push(line);
		}

		// Questions, the lines between them, and one asked once it's closed.
		const lines = readline.createInterface({
			"input": reading("Ada\n", "not asked\n", "36\n"),
			"output": output,
			"prompt": "$ "
		});

		lines.on("line", (line) => seen.push(["line", line]));
		lines.on("close", () => seen.push("closed"));
		lines.prompt();
		lines.question("Name? ", function(name) {
			seen.push(name, lines.getPrompt());
			lines.once("line", function() {
				lines.question("Age? ", (age) => seen.push(age));
			});
		});
		await new Promise((resolve) => {
			lines.once("close", resolve);
		});
		assert.throws(() => {
			lines.question("Again? ", () => undefined);
		}, { "code": "ERR_USE_AFTER_CLOSE" });

		const asked = readline.promises.createInterface({
			"input": reading("yes\n"),
			"output": output
		});

		seen.push(await asked.question("Sure? "));

		const controller = new AbortController();
		const stopped = readline.createInterface({
			"input": new PassThrough(),
			"output": output
		});

		// (a timer of its own, as AbortSignal.timeout's doesn't keep Node going)
		setTimeout(() => {
			controller.abort();
		}, 1);
		seen.push(await (promisify(stopped.question) as (...given: unknown[]) => Promise<unknown>).call(stopped, "Never? ", {
			"signal": controller.signal
		} as never).catch((error: unknown) => [(error as NodeJS.ErrnoException).name, (error as NodeJS.ErrnoException).code]));
		stopped.close();

		// The cursor calls write the same escapes.
		readline.cursorTo(output, 3);
		readline.cursorTo(output, 3, 4);
		readline.moveCursor(output, -1, 2);
		readline.moveCursor(output, 0, 0);
		readline.clearLine(output, -1);
		readline.clearLine(output, 0);
		readline.clearLine(output, 1);
		readline.clearScreenDown(output);
		await new readline.promises.Readline(output).cursorTo(1).moveCursor(1, -1).clearLine(0).rollback().clearScreenDown().commit();
		seen.push(output.read());

		return seen;
	}

	assert.deepEqual(await said(ours), await said(real));
}
