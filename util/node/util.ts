// Node's util: its inspect and format from node-inspect-extracted, its own util.js published apart, so values print
// as Node 24 prints them but for what only V8 sees from inside (a promise's value, an iterator's entries, a WeakMap's), and its
// parseArgs from @pkgjs/parseargs, the same parser published on its own. The rest is written here.
import assertShim from "node:assert";
import { parseArgs } from "@pkgjs/parseargs";
import { format, formatWithOptions, inspect, stripVTControlCharacters } from "node-inspect-extracted";
import { isEntry } from "./internal";

type Constructor = (abstract new (...args: never[]) => unknown) | ((...args: never[]) => unknown);

export function inherits(
	ctor: Constructor,
	superCtor: Constructor
): void {
	throw new Error("Not yet implemented.");
}

export function deprecate<T extends (...args: never[]) => unknown>(
	fn: T,
	msg: string,
	code?: string
): T {
	let warned = false;

	function deprecated(this: unknown, ...args: unknown[]) {
		if (!warned) {
			console.warn(`DeprecationWarning: ${msg}${code
				? ` (${code})`
				: ""}`);
			warned = true;
		}

		return fn.apply(this, args as never[]);
	}

	return deprecated as unknown as T;
}

// (what a function has its own promisified form under, as exec has)
const PROMISIFIED = Symbol.for("nodejs.util.promisify.custom");

export function promisify<T>(fn: (...args: never[]) => void): (...args: unknown[]) => Promise<T> {
	const own = (fn as { [PROMISIFIED]?: (...args: unknown[]) => Promise<T> })[PROMISIFIED];

	if (own !== undefined) {
		return own;
	}

	return function(this: unknown, ...args: unknown[]) {
		return new Promise((resolve, reject) => {
			Reflect.apply(fn, this, [...args, (error: Error | null, result: T) => {
				if (error) {
					reject(error);
				} else {
					resolve(result);
				}
			}]);
		});
	};
}

promisify.custom = PROMISIFIED;

export function callbackify<T>(fn: (...args: never[]) => Promise<T>): (...args: unknown[]) => void {
	throw new Error("Not yet implemented.");
}

export function isArray(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

// Returns a function that logs debug messages when NODE_DEBUG includes the section
export function debuglog(section: string): (...args: unknown[]) => void {
	const nodeDebug = (typeof process !== "undefined" && process.env?.["NODE_DEBUG"]) || "";
	const enabled = nodeDebug.toLowerCase().includes(section.toLowerCase());

	if (enabled) {
		return (...args: unknown[]) => {
			console.error(`${section.toUpperCase()} ${process?.pid || 0}:`, ...args);
		};
	}

  // Return a no-op function
	return () => {
		// (NODE_DEBUG doesn't name this section, so there's nothing to log)
	};
}

// Alias for debuglog
export const debug = debuglog;

// The ANSI codes that open and close each of Node's styles (util.inspect.colors).
const STYLES: Record<string, [number, number]> = {
	"reset": [0, 0],
	"bold": [1, 22],
	"dim": [2, 22],
	"italic": [3, 23],
	"underline": [4, 24],
	"blink": [5, 25],
	"inverse": [7, 27],
	"hidden": [8, 28],
	"strikethrough": [9, 29],
	"doubleunderline": [21, 24],
	"framed": [51, 54],
	"overlined": [53, 55],
	"gray": [90, 39],
	"grey": [90, 39],
	"bgGray": [100, 49],
	"bgGrey": [100, 49]
};

// (each color, its bright one, and each as a background)
for (const [index, color] of [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white"
].entries()) {
	const background = `bg${color[0].toUpperCase()}${color.slice(1)}`;

	STYLES[color] = [30 + index, 39];
	STYLES[`${color}Bright`] = [90 + index, 39];
	STYLES[background] = [40 + index, 49];
	STYLES[`${background}Bright`] = [100 + index, 49];
}

// Text in a style, or several, as Node's styleText writes it: plain where it's checked for a stream that can't show
// color, as a run's stdout, which isn't a terminal, can't. rolldown styles its warnings so.
export function styleText(format: string | string[], text: string, { validateStream = true, stream = globalThis.process?.stdout }: { "validateStream"?: boolean; "stream"?: { "isTTY"?: boolean } } = {}): string {
	let left = "";
	let right = "";

	for (const style of [format].flat()) {
		if (STYLES[style] === undefined && style !== "none") {
			throw new TypeError(`The argument 'format' must be one of: ${Object.keys(STYLES).join(", ")}. Received ${JSON.stringify(style)}`);
		}

		if (style !== "none") {
			left += `\u001B[${STYLES[style][0]}m`;
			right = `\u001B[${STYLES[style][1]}m${right}`;
		}
	}

	return validateStream && stream?.isTTY !== true
		? text
		: `${left}${text}${right}`;
}

// Whether two values are equal as assert.deepStrictEqual has them, by its own comparison: typescript-estree compares
// its project service's options so.
export function isDeepStrictEqual(actual: unknown, expected: unknown): boolean {
	try {
		assertShim.deepStrictEqual(actual, expected);

		return true;
	} catch {
		return false;
	}
}

type Is = (value: unknown) => boolean;

// Whether a value is what a built-in's own method takes, which a class of the same name or a tag set on it isn't.
function takenBy(method: ((this: never) => unknown) | undefined): Is {
	return (value) => {
		if (typeof value !== "object" || value === null || method === undefined) {
			return false;
		}

		try {
			Reflect.apply(method, value, []);

			return true;
		} catch {
			return false;
		}
	};
}

function getter(prototype: object | undefined, name: string | symbol) {
	return prototype === undefined
		? undefined
		: Object.getOwnPropertyDescriptor(prototype, name)?.get;
}

const typedArray = getter(Object.getPrototypeOf(Uint8Array.prototype) as object, Symbol.toStringTag);

const arrayOf = (name: string): Is => (value) => Reflect.apply(typedArray, value, []) === name;

const tagged = (tag: string): Is => (value) => Object.prototype.toString.call(value) === `[object ${tag}]`;

function boxed(kind: string): Is {
	return (value) => typeof value === "object" && value !== null && tagged(kind)(value) && takenBy({
		"Number": Number.prototype.valueOf,
		"String": String.prototype.valueOf,
		"Boolean": Boolean.prototype.valueOf,
		"BigInt": BigInt.prototype.valueOf,
		"Symbol": Symbol.prototype.valueOf
	}[kind])(value);
}

const isArrayBuffer = takenBy(getter(ArrayBuffer.prototype, "byteLength"));
const isSharedArrayBuffer = takenBy(getter(globalThis.SharedArrayBuffer?.prototype, "byteLength"));
const BOXES = {
	"isNumberObject": boxed("Number"),
	"isStringObject": boxed("String"),
	"isBooleanObject": boxed("Boolean"),
	"isBigIntObject": boxed("BigInt"),
	"isSymbolObject": boxed("Symbol")
};

// (isProxy and isExternal are false of everything, as only the engine can tell)
export const types = {
	...BOXES,
	"isBoxedPrimitive": (value: unknown): boolean => Object.values(BOXES).some((is) => is(value)),
	"isRegExp": takenBy(getter(RegExp.prototype, "source")),
	"isDate": takenBy(Date.prototype.getTime),
	"isArgumentsObject": (value: unknown): boolean => tagged("Arguments")(value) && !(Symbol.toStringTag in (value as object)),
	"isArrayBuffer": isArrayBuffer,
	"isSharedArrayBuffer": isSharedArrayBuffer,
	"isAnyArrayBuffer": (value: unknown): boolean => isArrayBuffer(value) || isSharedArrayBuffer(value),
	"isArrayBufferView": (value: unknown): boolean => ArrayBuffer.isView(value),
	"isDataView": (value: unknown): boolean => ArrayBuffer.isView(value) && Reflect.apply(typedArray, value, []) === undefined,
	"isTypedArray": (value: unknown): boolean => Reflect.apply(typedArray, value, []) !== undefined,
	"isInt8Array": arrayOf("Int8Array"),
	"isUint8Array": arrayOf("Uint8Array"),
	"isUint8ClampedArray": arrayOf("Uint8ClampedArray"),
	"isInt16Array": arrayOf("Int16Array"),
	"isUint16Array": arrayOf("Uint16Array"),
	"isInt32Array": arrayOf("Int32Array"),
	"isUint32Array": arrayOf("Uint32Array"),
	"isFloat16Array": arrayOf("Float16Array"),
	"isFloat32Array": arrayOf("Float32Array"),
	"isFloat64Array": arrayOf("Float64Array"),
	"isBigInt64Array": arrayOf("BigInt64Array"),
	"isBigUint64Array": arrayOf("BigUint64Array"),
	"isAsyncFunction": (value: unknown): boolean => typeof value === "function" && ["AsyncFunction", "AsyncGeneratorFunction"].some((tag) => tagged(tag)(value)),
	"isGeneratorFunction": (value: unknown): boolean => typeof value === "function" && ["GeneratorFunction", "AsyncGeneratorFunction"].some((tag) => tagged(tag)(value)),
	"isGeneratorObject": (value: unknown): boolean => ["Generator", "AsyncGenerator"].some((tag) => tagged(tag)(value)),
	"isPromise": (value: unknown): boolean => value instanceof Promise,
	"isMap": takenBy(getter(Map.prototype, "size")),
	"isSet": takenBy(getter(Set.prototype, "size")),
	"isMapIterator": tagged("Map Iterator"),
	"isSetIterator": tagged("Set Iterator"),
	"isWeakMap": takenBy(function(this: WeakMap<object, unknown>) {
		return WeakMap.prototype.has.call(this, {});
	}),
	"isWeakSet": takenBy(function(this: WeakSet<object>) {
		return WeakSet.prototype.has.call(this, {});
	}),
	"isNativeError": (value: unknown): boolean => tagged("Error")(value) && value instanceof Error,
	"isModuleNamespaceObject": (value: unknown): boolean => tagged("Module")(value) && Object.getPrototypeOf(value) === null,
	"isKeyObject": (value: unknown): boolean => tagged("KeyObject")(value),
	"isCryptoKey": (value: unknown): boolean => typeof CryptoKey === "function" && value instanceof CryptoKey,
	"isProxy": (_value: unknown): boolean => false,
	"isExternal": (_value: unknown): boolean => false
};

// Re-export TextEncoder and TextDecoder from global
export const { TextEncoder } = globalThis;
export const { TextDecoder } = globalThis;

export { format, formatWithOptions, inspect, parseArgs, stripVTControlCharacters };

export default {
	"format": format,
	"formatWithOptions": formatWithOptions,
	"inspect": inspect,
	"inherits": inherits,
	"deprecate": deprecate,
	"promisify": promisify,
	"callbackify": callbackify,
	"debuglog": debuglog,
	"debug": debug,
	"stripVTControlCharacters": stripVTControlCharacters,
	"styleText": styleText,
	"isDeepStrictEqual": isDeepStrictEqual,
	"isArray": isArray,
	"types": types,
	"TextEncoder": TextEncoder,
	"TextDecoder": TextDecoder,
	"parseArgs": parseArgs
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const node = await import("node:util");

	// An object with no format, and what follows a format's placeholders, are printed as Node's format prints them, as
	// workerd's logs print a Worker's console.log of a record.
	const record = { "path": "/health", "level": 30 };
	const nested = { "x": 1 };

	assert.equal(format(record), node.format(record));
	assert.equal(format("a %s", "b", nested), node.format("a %s", "b", nested));
	assert.equal(format("plain", 2, "three"), node.format("plain", 2, "three"));

	// A function that has its own promisified form gives that, and another is called as the method it was.
	const { execFile } = await import("node:child_process");

	assert.equal(promisify(execFile), node.promisify(execFile));
	assert.equal(promisify.custom, node.promisify.custom);
	assert.equal(await { "n": 2, "twice": promisify(function(this: { "n": number }, by: number, done: (error: null, value: number) => void) {
		done(null, this.n * by);
	}) }.twice(3), 6);

	// Values are inspected as Node inspects them, past two levels, by class and across lines, as a program logs them.
	class Point {
		public x = 1;
		public y = {
			"z": {
				"deep": {
					"deeper": [1, 2]
				}
			}
		};
	}

	const circular: Record<string, unknown> = {
		"name": "loop",
		"items": new Map([
			[
				"a",
				new Set([1])
			]
		])
	};

	circular["self"] = circular;

	for (const value of [
		new Point(),
		circular,
		Array.from({ "length": 30 }, (_, index) => `line ${index}`),
		new Error("Bad input.")
	]) {
		assert.equal(inspect(value), node.inspect(value));
		assert.equal(inspect(value, { "depth": 0, "colors": true }), node.inspect(value, { "depth": 0, "colors": true }));
	}

	// Styled text is Node's, each style's codes in turn, as rolldown styles its warnings.
	for (const style of [
		"red",
		["bold", "yellowBright"],
		["bgBlue", "underline", "gray"]
	]) {
		assert.equal(styleText(style, "warning", { "validateStream": false }), node.styleText(style as Parameters<typeof node.styleText>[0], "warning", { "validateStream": false }));
	}

	// Deep equality is assert.deepStrictEqual's, as Node's is.
	const same = {
		"project": ["a"]
	};
	const numbered = {
		"project": [1]
	};
	const named = {
		"project": ["1"]
	};

	assert.equal(isDeepStrictEqual(same, structuredClone(same)), true);
	assert.equal(isDeepStrictEqual(numbered, named), node.isDeepStrictEqual(numbered, named));

	// Each value is of the types Node says it is, and of no other: a tag or a prototype set on an object makes it neither.
	const kinds: unknown[] = [
		undefined,
		null,
		1,
		"a",
		{},
		[],
		new Object(1),
		new Object("a"),
		new Object(false),
		new Object(1n),
		new Object(Symbol("a")),
		new Date(),
		/a/u,
		new Map(),
		new Set(),
		new WeakMap(),
		new WeakSet(),
		new Map().keys(),
		new Set().values(),
		Promise.resolve(),
		new ArrayBuffer(1),
		new SharedArrayBuffer(1),
		new DataView(new ArrayBuffer(1)),
		new Uint8Array(1),
		new BigInt64Array(1),
		Buffer.from("a"),
		new Error("a"),
		new TypeError("a"),
		() => 1,
		async () => 1,
		function *() {},
		async function *() {},
		(function *() {})(),
		node,
		(function() {
			// eslint-disable-next-line prefer-rest-params -- isArgumentsObject is asked about one
			return arguments;
		})(),
		{ [Symbol.toStringTag]: "Map" },
		Object.create(Map.prototype),
		Object.create(Date.prototype)
	];

	for (const [at, kind] of kinds.entries()) {
		assert.deepEqual(Object.keys(types).filter((name) => types[name as keyof typeof types](kind)), Object.keys(types).filter((name) => (node.types as unknown as Record<string, Is>)[name](kind)), String(at));
	}
}
