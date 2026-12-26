// Node 24's readline: its lines, its questions and its cursor calls, answering as Node's do, and on a terminal its line
// editor, history and completion, a key at a time (./keypress). Of the editor's keys, yank, undo and redo do nothing.
import type { Key } from "./keypress";
import { EventEmitter, on } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node-inspect-extracted";
import { AbortError, isEntry, SymbolDispose, validateAbortSignal } from "./internal";
import { emitKeypressEvents as emitKeys } from "./keypress";

interface Input extends EventEmitter { "pause": () => unknown; "resume": () => unknown; "setRawMode"?: (mode: boolean) => unknown }

interface Output { "write": (text: string, callback?: () => void) => boolean; "isTTY"?: boolean; "columns"?: number; "on"?: (event: string, listener: () => void) => unknown; "off"?: (event: string, listener: () => void) => unknown }

type Completed = [string[], string];

type Completer = ((line: string) => Completed | Promise<Completed>) | ((line: string, answer: (error: Error | null, completed?: Completed) => void) => void);

interface InterfaceOptions { "input": Input; "output"?: Output | null; "terminal"?: boolean; "prompt"?: string; "crlfDelay"?: number; "signal"?: AbortSignal; "completer"?: Completer; "history"?: string[]; "historySize"?: number; "removeHistoryDuplicates"?: boolean; "escapeCodeTimeout"?: number; "tabSize"?: number }

interface QuestionOptions { "signal"?: AbortSignal }

const CRLF_MS = 100;
const HISTORY = 30;
const TAB = 8;
const ESCAPE_MS = 500;
// (a word before the cursor is read backwards)
const WORD_BEFORE = /^\s*(?:[^\w\s]+|\w+)?/u;
const WORD_AFTER = /^(?:\s+|[^\w\s]+|\w+)\s*/u;
const NO_WIDTH = /^[\p{Cc}\p{Cf}\p{Me}\p{Mn}]$/u;
const WIDE = /^(?:\p{Emoji_Presentation}|[\u1100-\u115F\u2E80-\u303E\u3041-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}])$/u;
const LINE_ENDING = /\r?\n|\r(?!\n)|\u2028|\u2029/u;

const promisified = Symbol.for("nodejs.util.promisify.custom");

function closed(): Error {
	return Object.assign(new Error("readline was closed"), { "code": "ERR_USE_AFTER_CLOSE" });
}

// (how many columns of a terminal a character takes)
function widthOf(character: string): number {
	if (NO_WIDTH.test(character)) {
		return 0;
	}

	return WIDE.test(character)
		? 2
		: 1;
}

const textWidth = (text: string): number => [...stripVTControlCharacters(text)].reduce((width, character) => width + widthOf(character), 0);

function shared(texts: string[]): string {
	const [first = "", ...rest] = texts;
	let length = first.length;

	for (const text of rest) {
		while (!text.startsWith(first.slice(0, length))) {
			length -= 1;
		}
	}

	return first.slice(0, length);
}

const aborted = (signal: AbortSignal): Error => new AbortError(undefined, { "cause": signal.reason });

export class Interface extends EventEmitter {
	public readonly input: Input;
	public readonly output: Output | null | undefined;
	public readonly terminal: boolean;
	public readonly historySize: number;
	public readonly tabSize: number;
	public readonly removeHistoryDuplicates: boolean;
	public readonly completer: Completer | undefined;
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
	// (its place in the history, -1 for the line being typed, and what that line began with)
	private historyIndex = -1;
	private search: string | undefined;
	// (how many rows down from the prompt's first the cursor is)
	private rows = 0;
	private lastKey: Key | undefined;
	private readonly keys: { "completes": boolean; "escapeCodeTimeout": number };

	public constructor(input: Input | InterfaceOptions, output?: Output, completer?: Completer, terminal?: boolean) {
		super();

		const options = "input" in input
			? input
			: { "input": input, "output": output, "completer": completer, "terminal": terminal } as InterfaceOptions;

		this.terminal = options.terminal ?? options.output?.isTTY === true;
		this.history = options.history ?? [];
		this.historySize = options.historySize ?? HISTORY;
		this.removeHistoryDuplicates = options.removeHistoryDuplicates === true;
		this.tabSize = options.tabSize ?? TAB;
		this.completer = options.completer;
		this.keys = { "completes": true, "escapeCodeTimeout": options.escapeCodeTimeout ?? ESCAPE_MS };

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
			const last = this.terminal
				? this.line
				: this.held;

			if (last !== "") {
				this.emit("line", last);
			}

			this.close();
		};

		const pressed = (text: string | undefined, key: Key) => {
			this.press(text, key);
		};

		const resized = () => {
			this.refresh();
		};

		this.input.on("error", failed);
		this.input.on("end", ended);

		if (this.terminal) {
			emitKeys(this.input, this.keys);
			this.input.on("keypress", pressed);
			this.input.setRawMode?.(true);
			this.output?.on?.("resize", resized);
		} else {
			this.input.on("data", heard);
		}

		this.once("close", () => {
			this.input.off("data", heard);
			this.input.off("keypress", pressed);
			this.input.off("error", failed);
			this.input.off("end", ended);
			this.output?.off?.("resize", resized);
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

	public prompt(preserveCursor?: boolean): void {
		if (this.paused) {
			this.resume();
		}

		if (this.terminal) {
			if (preserveCursor !== true) {
				this.cursor = 0;
			}

			this.refresh();
		} else {
			this.output?.write(this.query);
		}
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

	// (a key as well, on a terminal: `write(null, { "ctrl": true, "name": "u" })`)
	public write(data: Uint8Array | string | null | undefined, key?: Key): void {
		if (this.closed) {
			throw closed();
		}

		if (this.paused) {
			this.resume();
		}

		if (this.terminal) {
			this.press(typeof data === "string" || data === null || data === undefined
				? data ?? undefined
				: this.decoder.write(data), key ?? {});
		} else {
			this.take(data ?? undefined);
		}
	}

	public close(): void {
		if (this.closed) {
			return;
		}

		this.pause();

		if (this.terminal) {
			this.input.setRawMode?.(false);
		}

		this.closed = true;
		this.emit("close");
	}

	public getCursorPos(): { "rows": number; "cols": number } {
		return this.placeOf(this.query + this.line.slice(0, this.cursor));
	}

	public clearLine(): void {
		this.move(Infinity);
		this.output?.write("\r\n");
		this.line = "";
		this.cursor = 0;
		this.rows = 0;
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

	// Where the cursor is after a text that begins at a row's start.
	private placeOf(text: string): { "rows": number; "cols": number } {
		const { columns } = this;
		let at = 0;
		let rows = 0;

		for (const character of stripVTControlCharacters(text)) {
			if (character === "\n") {
				rows += Math.ceil(at / columns) || 1;
				at = 0;
			} else if (character === "\t") {
				at += this.tabSize - at % this.tabSize;
			} else {
				const width = widthOf(character);

				// (one of two columns isn't cut by the row's end)
				at += width === 2 && (at + 1) % columns === 0
					? 3
					: width;
			}
		}

		const cols = at % columns;

		return { "rows": rows + (at - cols) / columns, "cols": cols };
	}

	private refresh(): void {
		const text = this.query + this.line;
		const end = this.placeOf(text);
		const at = this.getCursorPos();

		if (this.rows > 0) {
			moveCursor(this.output, 0, -this.rows);
		}

		cursorTo(this.output, 0);
		clearScreenDown(this.output);
		this.output?.write(text);

		// (a terminal goes on to the next row only as something's written there)
		if (end.cols === 0) {
			this.output?.write(" ");
		}

		cursorTo(this.output, at.cols);

		if (end.rows > at.rows) {
			moveCursor(this.output, 0, at.rows - end.rows);
		}

		this.rows = at.rows;
	}

	private move(by: number): void {
		if (by === 0) {
			return;
		}

		const before = this.getCursorPos();

		this.cursor = Math.min(Math.max(this.cursor + by, 0), this.line.length);

		const after = this.getCursorPos();

		if (before.rows === after.rows) {
			moveCursor(this.output, after.cols - before.cols, 0);
		} else {
			this.refresh();
		}
	}

	private insert(text: string): void {
		const before = this.getCursorPos();
		const amid = this.cursor < this.line.length;

		this.line = this.line.slice(0, this.cursor) + text + this.line.slice(this.cursor);
		this.cursor += text.length;

		// (keys that come together, as pasted ones do, are drawn once, at the last)
		if ((amid || before.rows < this.getCursorPos().rows) && this.keys.completes) {
			this.refresh();
		} else {
			this.output?.write(text);
		}
	}

	// The line as an edit leaves it: what's before the cursor, and what's after.
	private edited(before: string, after: string): void {
		this.line = before + after;
		this.cursor = before.length;
		this.refresh();
	}

	// (how much of the line a word or a character is, to either side of the cursor)
	private wordBefore(): number {
		return WORD_BEFORE.exec([...this.line.slice(0, this.cursor)].toReversed().join(""))[0].length;
	}

	private wordAfter(): number {
		return WORD_AFTER.exec(this.line.slice(this.cursor))?.[0].length ?? 0;
	}

	private before(): number {
		return [...this.line.slice(0, this.cursor)].at(-1)?.length ?? 0;
	}

	private after(): number {
		return [...this.line.slice(this.cursor)][0]?.length ?? 0;
	}

	private cut(before: number, after: number): void {
		if (before > 0 || after > 0) {
			this.edited(this.line.slice(0, this.cursor - before), this.line.slice(this.cursor + after));
		}
	}

	private entered(): void {
		const line = this.remembered();

		this.clearLine();
		this.say(line);
	}

	private remembered(): string {
		const { line, history } = this;

		if (line.trim() !== "" && this.historySize > 0) {
			if (history[0] !== line) {
				if (this.removeHistoryDuplicates && history.includes(line)) {
					history.splice(history.indexOf(line), 1);
				}

				history.unshift(line);
				history.splice(this.historySize);
			}

			this.historyIndex = -1;
			this.emit("history", history);
		}

		return line;
	}

	// (the next line of the history, one way or the other, that begins as the line being typed did; past either end, what
	// it began with)
	private recall(by: -1 | 1): void {
		const { history } = this;
		const search = this.search ?? "";
		let index = this.historyIndex + by;

		if (by === -1
			? this.historyIndex < 0
			: this.historyIndex >= history.length || history.length === 0) {
			return;
		}

		while (index >= 0 && index < history.length && (!history[index].startsWith(search) || history[index] === this.line)) {
			index += by;
		}

		this.historyIndex = index;
		this.edited(history[index] ?? search, "");
	}

	private async complete(again: boolean): Promise<void> {
		const { completer } = this;
		const line = this.line.slice(0, this.cursor);

		this.pause();

		let answered: Completed | undefined;

		try {
			answered = completer.length === 2
				? await new Promise<Completed>(function(resolve, reject) {
					(completer as (line: string, answer: (error: Error | null, completed?: Completed) => void) => void)(line, function(error, completed) {
						if (error) {
							reject(error);
						} else {
							resolve(completed);
						}
					});
				})
				: await (completer as (line: string) => Completed | Promise<Completed>)(line);
		} catch (error) {
			this.output?.write(`Tab completion error: ${String(error)}`);
		}

		if (this.closed) {
			return;
		}

		this.resume();

		if (answered === undefined || answered[0].length === 0) {
			return;
		}

		const [completions, on] = answered;
		const prefix = shared(completions.filter((completion) => completion !== ""));

		if (prefix.startsWith(on) && prefix.length > on.length) {
			this.insert(prefix.slice(on.length));
		} else if (!on.startsWith(prefix)) {
			this.edited(this.line.slice(0, this.cursor - on.length) + prefix, this.line.slice(this.cursor));
		} else if (again) {
			this.output?.write(this.listed(completions));
			this.refresh();
		}
	}

	private listed(completions: string[]): string {
		const widths = completions.map(textWidth);
		const width = Math.max(...widths) + 2;
		const most = this.columns === Infinity
			? 1
			: Math.floor(this.columns / width) || 1;
		let text = "\r\n";
		let count = 0;
		let gap = 0;

		for (const [index, completion] of completions.entries()) {
			if (count === most || completion === "") {
				text += "\r\n";
				count = 0;
				gap = 0;
			} else {
				text += " ".repeat(gap);
			}

			if (completion === "") {
				text += "\r\n";
			} else {
				text += completion;
				gap = width - widths[index];
				count += 1;
			}
		}

		return count === 0
			? text
			: text + "\r\n\r\n";
	}

	private press(text: string | undefined, key: Key): void {
		const { name, ctrl = false, meta = false, shift = false } = key;
		const { lastKey } = this;

		this.lastKey = key;

		if (name === "escape") {
			return;
		}

		if ((name === "up" || name === "down") && !ctrl && !meta && !shift) {
			this.search ??= this.line.slice(0, this.cursor);
		} else if (this.search !== undefined) {
			this.search = undefined;

			if (this.history.length === this.historyIndex) {
				this.historyIndex = -1;
			}
		}

		if (ctrl) {
			this.controlled(name, shift);

			return;
		}

		if (meta) {
			this.altered(name);

			return;
		}

		const { returned } = this;

		this.returned = 0;

		if (name === "return") {
			this.returned = Date.now();
			this.entered();
		} else if (name === "enter") {
			// (the \n of a \r\n)
			if (returned === 0 || Date.now() - returned > this.crlfDelay) {
				this.entered();
			}
		} else if (name === "tab" && this.completer !== undefined && this.keys.completes) {
			void this.complete(lastKey?.name === "tab");
		} else if (!this.moved(name) && text !== undefined && text !== "") {
			for (const [index, line] of text.split(LINE_ENDING).entries()) {
				if (index > 0) {
					this.entered();
				}

				if (line !== "") {
					this.insert(line);
				}
			}
		}
	}

	private moved(name: string | undefined): boolean {
		switch (name) {
			case "backspace":
				this.cut(this.before(), 0);
				break;
			case "delete":
				this.cut(0, this.after());
				break;
			case "left":
				this.move(-this.before());
				break;
			case "right":
				this.move(this.after());
				break;
			case "home":
				this.move(-Infinity);
				break;
			case "end":
				this.move(Infinity);
				break;
			case "up":
				this.recall(1);
				break;
			case "down":
				this.recall(-1);
				break;
			default:
				return false;
		}

		return true;
	}

	private controlled(name: string | undefined, shift: boolean): void {
		const { line, cursor } = this;

		if (shift) {
			if (name === "backspace") {
				this.edited("", line.slice(cursor));
			} else if (name === "delete") {
				this.edited(line.slice(0, cursor), "");
			}

			return;
		}

		switch (name) {
			case "c":
				if (this.listenerCount("SIGINT") > 0) {
					this.emit("SIGINT");
				} else {
					this.close();
				}

				break;
			case "d":
				if (line === "") {
					this.close();
				} else {
					this.moved("delete");
				}

				break;
			case "h":
				this.moved("backspace");
				break;
			case "u":
				this.edited("", line.slice(cursor));
				break;
			case "k":
				this.edited(line.slice(0, cursor), "");
				break;
			case "a":
				this.moved("home");
				break;
			case "e":
				this.moved("end");
				break;
			case "b":
				this.moved("left");
				break;
			case "f":
				this.moved("right");
				break;
			case "p":
				this.moved("up");
				break;
			case "n":
				this.moved("down");
				break;
			case "l":
				cursorTo(this.output, 0, 0);
				clearScreenDown(this.output);
				this.refresh();
				break;
			case "w":
			case "backspace":
				this.cut(this.wordBefore(), 0);
				break;
			case "delete":
				this.cut(0, this.wordAfter());
				break;
			case "left":
				this.move(-this.wordBefore());
				break;
			case "right":
				this.move(this.wordAfter());
				break;
			default:
				break;
		}
	}

	private altered(name: string | undefined): void {
		switch (name) {
			case "b":
				this.move(-this.wordBefore());
				break;
			case "f":
				this.move(this.wordAfter());
				break;
			case "d":
			case "delete":
				this.cut(0, this.wordAfter());
				break;
			case "backspace":
				this.cut(this.wordBefore(), 0);
				break;
			default:
				break;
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

export function createInterface(input: Input | InterfaceOptions, output?: Output, completer?: Completer, terminal?: boolean): Interface {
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

export function emitKeypressEvents(stream: EventEmitter): void {
	emitKeys(stream);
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
	"createInterface": (input: Input | InterfaceOptions, output?: Output, completer?: Completer, terminal?: boolean): PromisesInterface => new PromisesInterface(input, output, completer, terminal)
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
		"moveCursor": moveCursor,
		"emitKeypressEvents": emitKeypressEvents
	} as unknown as typeof real;

	// What a person types on a terminal comes to the same line, drawn the same, as wide as it is: each key, on a line
	// with something either side of the cursor and in a paste, with a history and completions.
	async function typed(readline: typeof real, columns: number): Promise<unknown[]> {
		const seen: unknown[] = [];
		const input = new PassThrough();
		const output = Object.assign(new PassThrough({ "encoding": "utf8" }), { "columns": columns });
		const lines = readline.createInterface({
			"input": input,
			"output": output,
			"terminal": true,
			"historySize": 3,
			"removeHistoryDuplicates": true,
			"prompt": "\u001B[1m?\u001B[0m ",
			"completer": (line: string) => [["foo", "foe", "bar"].filter((each) => each.startsWith(line)), line]
		});

		input.on("keypress", (text, key) => seen.push([text, { ...key }]));
		lines.on("line", (line) => seen.push(["line", line]));
		lines.on("SIGINT", () => seen.push("SIGINT"));
		lines.on("close", () => seen.push("closed"));
		lines.prompt();

		const between = ["one two-three", "\u001B[D", "\u001Bb"];
		const keys = ["\r", "\u001B[A", "\u001B[A", "\u001B[B", "\u001BOA", "\u0010", "\u000E", "\u001B[C", "\u001B[H", "\u001B[F", "\u001B[3~", "\u007F", "\b", "\u0001", "\u0005", "\u0002", "\u0006", "\u000B", "\u0015", "\u0017", "\u000C", "\u001Bf", "\u001Bd", "\u001B\u007F", "\u001B[1;5C", "\u001B[1;5D", "\u001B[3;5~", "\u001B[15~", "\u001B[<", "é日本😀", "a\tb\rc", "\r\n", "\u0004", "\u0003"];

		for (const key of [...keys.flatMap((key) => [...between, key]), "\r", "fo", "\t", "\t", "\u0015", "b", "\t", "\u0015", "\u0004"]) {
			input.write(key);
			await new Promise((resolve) => {
				setTimeout(resolve, 1);
			});
			seen.push([key, lines.line, lines.cursor, { ...lines.getCursorPos() }]);
		}

		seen.push(output.read());

		return seen;
	}

	for (const columns of [80, 9]) {
		assert.deepEqual(await typed(ours, columns), await typed(real, columns));
	}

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
