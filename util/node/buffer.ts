// (the package, not Node's built-in, by its file; its types have only Buffer)
import * as feross from "buffer/index.js";
import { isEntry } from "./internal";

// (kMaxLength is feross's, the longest Buffer it makes, not Node 24's 2 ** 53 - 1)
const { "Buffer": FerossBuffer, INSPECT_MAX_BYTES, kMaxLength, SlowBuffer } = feross as unknown as typeof import("node:buffer") & { "SlowBuffer": typeof Buffer };

type Call = (...values: unknown[]) => unknown;

// Node's base64url, which feross's Buffer hasn't. Its base64 reads base64url already, since its decoder takes - and _,
// so written it's base64 with + and / as - and _, and no padding.
const named = (encoding: unknown) => typeof encoding === "string" && encoding.toLowerCase() === "base64url";

function wrap(calls: object, name: string, around: (original: Call, self: unknown, values: unknown[]) => unknown): void {
	const original = Reflect.get(calls, name) as Call;

	Reflect.set(calls, name, function(this: unknown, ...values: unknown[]) {
		return around(original, this, values);
	});
}

const asBase64 = (original: Call, self: unknown, values: unknown[]) => Reflect.apply(original, self, values.map((each) => (named(each)
	? "base64"
	: each)));

wrap(FerossBuffer, "from", asBase64);
wrap(FerossBuffer, "byteLength", asBase64);
wrap(FerossBuffer.prototype, "write", asBase64);
wrap(FerossBuffer, "isEncoding", (original, self, [encoding]) => named(encoding) || Reflect.apply(original, self, [encoding]));
wrap(FerossBuffer.prototype, "toString", function(original, self, [encoding, ...range]) {
	if (!named(encoding)) {
		return Reflect.apply(original, self, [encoding, ...range]);
	}

	return (Reflect.apply(original as (...values: unknown[]) => string, self, ["base64", ...range])).replaceAll("+", "-").replaceAll("/", "_").replace(/[=]+$/u, "");
});

export const Buffer = FerossBuffer as unknown as typeof globalThis.Buffer;

export const { Blob, File } = globalThis;

export const atob = globalThis.atob.bind(globalThis);

export const btoa = globalThis.btoa.bind(globalThis);

// (Node 24's, V8's longest string)
export const kStringMaxLength = 536_870_888;

export const constants = {
	"MAX_LENGTH": kMaxLength,
	"MAX_STRING_LENGTH": kStringMaxLength
};

const bytesOf = (input: ArrayBuffer | ArrayBufferView) => (ArrayBuffer.isView(input)
	? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
	: new Uint8Array(input));

// (ws checks every text frame with it)
export function isUtf8(input: ArrayBuffer | ArrayBufferView): boolean {
	try {
		new TextDecoder("utf-8", { "fatal": true }).decode(bytesOf(input));

		return true;
	} catch {
		return false;
	}
}

export function isAscii(input: ArrayBuffer | ArrayBufferView): boolean {
	return bytesOf(input).every((byte) => byte < 0x80);
}

export function resolveObjectURL(id: string): Blob | undefined {
	throw new Error("Not yet implemented.");
}

export function transcode(source: Uint8Array, fromEncoding: string, toEncoding: string): Uint8Array {
	throw new Error("Not yet implemented.");
}

export { INSPECT_MAX_BYTES, kMaxLength, SlowBuffer };

const buffer = {
	"Blob": Blob,
	"Buffer": Buffer,
	"File": File,
	"INSPECT_MAX_BYTES": INSPECT_MAX_BYTES,
	"SlowBuffer": SlowBuffer,
	"atob": atob,
	"btoa": btoa,
	"constants": constants,
	"isAscii": isAscii,
	"isUtf8": isUtf8,
	"kMaxLength": kMaxLength,
	"kStringMaxLength": kStringMaxLength,
	"resolveObjectURL": resolveObjectURL,
	"transcode": transcode
};

export default buffer;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle, in node:process's import cycle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const node = await import("node:buffer");
		const bytes = [0xFB, 0xFF, 0x3E, 0x00, 0xE2, 0x82, 0xAC];

		// It has every name Node's has, as a program imports them.
		const names = Object.keys(node).filter((name) => name !== "default").sort();

		assert.deepEqual(Object.keys(buffer).sort(), names);

		// base64url is read and written as Node's is, as a JWK's key is written.
		const written = node.Buffer.from(bytes).toString("base64url");

		assert.equal(Buffer.from(bytes).toString("base64url"), written);
		assert.equal(Buffer.from(bytes).toString("base64url", 1, 4), node.Buffer.from(bytes).toString("base64url", 1, 4));
		assert.deepEqual([...Buffer.from(written, "base64url")], bytes);
		assert.equal(Buffer.byteLength(written, "base64url"), node.Buffer.byteLength(written, "base64url"));
		assert.equal(Buffer.isEncoding("BASE64URL"), true);

		const target = Buffer.alloc(4);

		assert.equal(target.write("_-8", "base64url"), 2);
		assert.deepEqual([...target], [0xFF, 0xEF, 0, 0]);

		// UTF-8 and ASCII are told as Node tells them, as ws checks a text frame.
		for (const input of [[], [0x68, 0xC3, 0xA9], [0xC3, 0x28], [0xED, 0xA0, 0x80], [0x7F], [0x80], [0xF0, 0x9F, 0x98, 0x80]]) {
			const view = new Uint8Array([9, ...input]).subarray(1);

			assert.equal(isUtf8(view), node.isUtf8(view), `isUtf8 of ${input.join(",")}`);
			assert.equal(isAscii(view), node.isAscii(view), `isAscii of ${input.join(",")}`);
			assert.equal(isUtf8(view.slice().buffer), node.isUtf8(view.slice().buffer));
		}

		assert.deepEqual(Object.keys(constants), Object.keys(node.constants));
		assert.equal(constants.MAX_STRING_LENGTH, node.constants.MAX_STRING_LENGTH);
		assert.equal(kStringMaxLength, node.kStringMaxLength);
	})();
}
