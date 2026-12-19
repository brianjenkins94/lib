// util/env's isEntry, which a port can't import: env imports node:path and node:url, both ports, so a port's import of it is a cycle
export function isEntry(meta: { "url": string }): boolean {
	const process = Reflect.get(globalThis, "process") as NodeJS.Process | undefined;
	const entry = process?.argv?.[1];

	if (entry === undefined || typeof process.getBuiltinModule !== "function") {
		return false;
	}

	const fs = process.getBuiltinModule("node:fs");
	const url = process.getBuiltinModule("node:url");

	try {
		return fs.realpathSync(entry) === fs.realpathSync(url.fileURLToPath(meta.url));
	} catch {
		return false;
	}
}

export const kEmptyObject = Object.freeze({ "__proto__": null });

export const SymbolDispose: symbol = Symbol.dispose ?? Symbol.for("nodejs.dispose");

function describe(value: unknown): string {
	if (value === null || value === undefined) {
		return `Received ${String(value)}`;
	}

	if (typeof value === "function") {
		return `Received function ${value.name === ""
			? "<anonymous>"
			: value.name}`;
	}

	if (typeof value === "object") {
		return value.constructor?.name === undefined
			? "Received an instance of Object"
			: `Received an instance of ${value.constructor.name}`;
	}

	const shown = String(value).length > 28
		? `${String(value).slice(0, 25)}...`
		: String(value);

	return `Received type ${typeof value} (${typeof value === "string"
		? `'${shown}'`
		: shown})`;
}

function coded<E extends Error>(error: E, code: string): E {
	Object.defineProperty(error, "code", {
		"value": code,
		"writable": true,
		"configurable": true,
		"enumerable": true
	});

	return error;
}

// (Node names these as types, in lower case, and any other capitalized name as a class)
const kTypes = [
	"string",
	"function",
	"number",
	"object",
	"Function",
	"Object",
	"boolean",
	"bigint",
	"symbol"
];

function listed(names: string[]): string {
	return names.length > 2
		? `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`
		: names.join(" or ");
}

export class ErrInvalidArgType extends TypeError {
	public constructor(name: string, expected: string | string[], actual: unknown) {
		const types = [];
		const instances = [];
		const other = [];

		for (const value of [expected].flat()) {
			if (kTypes.includes(value)) {
				types.push(value.toLowerCase());
			} else if (/^[A-Z][\w$]*$/u.test(value)) {
				instances.push(value);
			} else {
				other.push(value);
			}
		}

		// (object goes among the classes when there are any, to tell them apart)
		if (instances.length > 0 && types.includes("object")) {
			types.splice(types.indexOf("object"), 1);
			instances.push("Object");
		}

		const kinds = [];

		if (types.length > 0) {
			kinds.push(`${types.length > 1
				? "one of type"
				: "of type"} ${listed(types)}`);
		}

		if (instances.length > 0) {
			kinds.push(`an instance of ${listed(instances)}`);
		}

		if (other.length > 0) {
			kinds.push(other.length > 1
				? `one of ${listed(other)}`
				: other[0]);
		}

		super(`The "${name}" ${name.includes(".")
			? "property"
			: "argument"} must be ${kinds.join(" or ")}. ${describe(actual)}`);
		coded(this, "ERR_INVALID_ARG_TYPE");
	}
}

export class ErrOutOfRange extends RangeError {
	public constructor(name: string, range: string, actual: unknown) {
		super(`The value of "${name}" is out of range. It must be ${range}. Received ${String(actual)}`);
		coded(this, "ERR_OUT_OF_RANGE");
	}
}

export class ErrBufferTooLarge extends RangeError {
	public constructor(max: number) {
		super(`Cannot create a Buffer larger than ${String(max)} bytes`);
		coded(this, "ERR_BUFFER_TOO_LARGE");
	}
}

export class ErrBrotliInvalidParam extends RangeError {
	public constructor(key: string) {
		super(`${key} is not a valid Brotli parameter`);
		coded(this, "ERR_BROTLI_INVALID_PARAM");
	}
}

export class ErrZstdInvalidParam extends RangeError {
	public constructor(key: string) {
		super(`${key} is not a valid zstd parameter`);
		coded(this, "ERR_ZSTD_INVALID_PARAM");
	}
}

export class ErrTrailingJunkAfterStreamEnd extends TypeError {
	public constructor() {
		super("Trailing junk found after the end of the compressed stream");
		coded(this, "ERR_TRAILING_JUNK_AFTER_STREAM_END");
	}
}

export class ErrUnhandledError extends Error {
	public context: unknown;

	public constructor(described: unknown) {
		super(described === undefined
			? "Unhandled error."
			: `Unhandled error. (${String(described)})`);
		coded(this, "ERR_UNHANDLED_ERROR");
	}
}

export class ErrInvalidUri extends URIError {
	public constructor() {
		super("URI malformed");
		coded(this, "ERR_INVALID_URI");
	}
}

export class ErrInvalidUrl extends TypeError {
	public readonly input: string;

	public constructor(input: string) {
		super("Invalid URL");
		coded(this, "ERR_INVALID_URL");
		this.input = input;
	}
}

export class ErrInvalidUrlScheme extends TypeError {
	public constructor(scheme: string) {
		super(`The URL must be of scheme ${scheme}`);
		coded(this, "ERR_INVALID_URL_SCHEME");
	}
}

export class ErrInvalidFileUrlHost extends TypeError {
	public constructor(platform: string) {
		super(`File URL host must be "localhost" or empty on ${platform}`);
		coded(this, "ERR_INVALID_FILE_URL_HOST");
	}
}

export class ErrInvalidFileUrlPath extends TypeError {
	public readonly input: unknown;

	public constructor(message: string, input: unknown) {
		super(`File URL path ${message}`);
		coded(this, "ERR_INVALID_FILE_URL_PATH");
		this.input = input;
	}
}

export class ErrMissingArgs extends TypeError {
	public constructor(name: string) {
		super(`The "${name}" argument must be specified`);
		coded(this, "ERR_MISSING_ARGS");
	}
}

export class AbortError extends Error {
	public constructor(message = "The operation was aborted", options = undefined) {
		super(message, options);
		this.name = "AbortError";
		coded(this, "ABORT_ERR");
	}
}

export function genericNodeError(message: string, properties: object): Error {
	return Object.assign(new Error(message), properties);
}

// (what Node's inspect would print for an unhandled 'error' that isn't an Error, near enough to read)
export function inspect(value: unknown): string {
	if (typeof value === "string") {
		return `'${value}'`;
	}

	try {
		return typeof value === "object" && value !== null
			? JSON.stringify(value)
			: String(value);
	} catch {
		return String(value);
	}
}

export function spliceOne(list: unknown[], index: number): void {
	for (; index + 1 < list.length; index++) {
		list[index] = list[index + 1];
	}

	list.pop();
}

export function validateFunction(value: unknown, name: string): void {
	if (typeof value !== "function") {
		throw new ErrInvalidArgType(name, "Function", value);
	}
}

export function validateBoolean(value: unknown, name: string): void {
	if (typeof value !== "boolean") {
		throw new ErrInvalidArgType(name, "boolean", value);
	}
}

export function validateString(value: unknown, name: string): void {
	if (typeof value !== "string") {
		throw new ErrInvalidArgType(name, "string", value);
	}
}

export function validateObject(value: unknown, name: string): void {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new ErrInvalidArgType(name, "Object", value);
	}
}

export function validateNumber(value: unknown, name: string, min?: number): void {
	if (typeof value !== "number") {
		throw new ErrInvalidArgType(name, "number", value);
	}

	if ((min !== undefined && value < min) || Number.isNaN(value)) {
		throw new ErrOutOfRange(name, `>= ${String(min)}`, value);
	}
}

export function validateInteger(value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): void {
	if (typeof value !== "number") {
		throw new ErrInvalidArgType(name, "number", value);
	}

	if (!Number.isInteger(value)) {
		throw new ErrOutOfRange(name, "an integer", value);
	}

	if (value < min || value > max) {
		throw new ErrOutOfRange(name, `>= ${String(min)} && <= ${String(max)}`, value);
	}
}

export function validateUint32(value: unknown, name: string, positive = false): void {
	validateInteger(value, name, positive
		? 1
		: 0, 4294967295);
}

// (false for undefined and NaN, which mean "the default")
export function validateFiniteNumber(value: unknown, name: string): boolean {
	if (value === undefined) {
		return false;
	}

	if (Number.isFinite(value)) {
		return true;
	}

	if (Number.isNaN(value)) {
		return false;
	}

	validateNumber(value, name);

	throw new ErrOutOfRange(name, "a finite number", value);
}

export function checkRangesOrGetDefault(value: unknown, name: string, lower: number, upper: number, fallback?: number): number {
	if (!validateFiniteNumber(value, name)) {
		return fallback;
	}

	if ((value as number) < lower || (value as number) > upper) {
		throw new ErrOutOfRange(name, `>= ${String(lower)} and <= ${String(upper)}`, value);
	}

	return value as number;
}

export function validateAbortSignal(signal: unknown, name: string): void {
	if (signal !== undefined && (signal === null || typeof signal !== "object" || !("aborted" in signal))) {
		throw new ErrInvalidArgType(name, "AbortSignal", signal);
	}
}
