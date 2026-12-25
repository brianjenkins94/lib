// A browser's crypto: Web Crypto where Node's call is asynchronous, and @noble's hashes and curves where it's synchronous,
// which Web Crypto can't be.

import { EventEmitter } from "node:events";
import { ed25519 } from "@noble/curves/ed25519.js";
import { argon2d, argon2i, argon2id } from "@noble/hashes/argon2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { isEntry } from "./internal";

// ============================================================================
// Random functions
// ============================================================================

export function randomBytes(size: number): Buffer {
	return Buffer.from(randomFillSync(new Uint8Array(size)));
}

// (the most a browser fills at once)
const FILLED = 65_536;

export function randomFillSync<T extends Uint8Array>(buffer: T, offset = 0, size = buffer.length - offset): T {
	for (let at = offset; at < offset + size; at += FILLED) {
		crypto.getRandomValues(buffer.subarray(at, Math.min(at + FILLED, offset + size)) as Uint8Array<ArrayBuffer>);
	}

	return buffer;
}

export function randomUUID(): string {
	return crypto.randomUUID();
}

export function randomInt(min: number, max?: number | ((error: Error | null, n: number) => void), callback?: (error: Error | null, n: number) => void): number | undefined {
	const [from, to] = typeof max === "number"
		? [min, max]
		: [0, min];
	const done = typeof max === "function"
		? max
		: callback;
	const range = to - from;

	if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) {
		throw Object.assign(new TypeError("The \"min\" and \"max\" arguments must be safe integers."), { "code": "ERR_INVALID_ARG_TYPE" });
	}

	if (range <= 0 || range >= 2 ** 48) {
		throw Object.assign(new RangeError(`The value of "max" is out of range. It must be greater than the value of "min" (${from}). Received ${to}`), { "code": "ERR_OUT_OF_RANGE" });
	}

	// (one past the last whole range is drawn again, so each is as likely as another)
	const most = 2 ** 48 - 2 ** 48 % range;
	const words = new Uint32Array(2);
	let drawn: number;

	do {
		crypto.getRandomValues(words);
		drawn = words[0] % 2 ** 16 * 2 ** 32 + words[1];
	} while (drawn >= most);

	if (done === undefined) {
		return from + drawn % range;
	}

	setTimeout(done, 0, null, from + drawn % range);

	return undefined;
}

export function getRandomValues<T extends ArrayBufferView<ArrayBuffer>>(array: T): T {
	return crypto.getRandomValues(array);
}

// ============================================================================
// Hash functions
// ============================================================================

class Hash {
	private readonly algorithm: string;
	private readonly data: Uint8Array[] = [];

	public constructor(algorithm: string) {
		this.algorithm = normalizeHashAlgorithm(algorithm);
	}

	public update(data: string | Buffer | Uint8Array, encoding?: string): this {
		let buffer: Buffer;

		if (typeof data === "string") {
			if (encoding === "base64") {
				buffer = Buffer.from(atob(data));
			} else {
				buffer = Buffer.from(data);
			}
		} else {
			buffer = Buffer.from(data);
		}

		this.data.push(buffer);

		return this;
	}

	public digest(encoding?: string): string | Buffer {
    // WebCrypto is async-only, so we store a pending promise and return a placeholder
    // This is a limitation - for sync usage, packages should use the async version
    // For now, we compute synchronously using a fallback
		const combined = concatBuffers(this.data);

    // Use synchronous hash implementation
		const hash = syncHash(combined, this.algorithm);

		return encodeResult(hash, encoding);
	}
}

export function createHash(algorithm: string): Hash {
	return new Hash(algorithm);
}

// A digest in one call, as Node's crypto.hash makes it, in hex unless it's told otherwise: Vite names its files so.
export function hash(algorithm: string, data: string | Buffer | Uint8Array, outputEncoding = "hex"): string | Buffer {
	return createHash(algorithm).update(data).digest(outputEncoding);
}

// ============================================================================
// HMAC functions
// ============================================================================

// What's fed to a Hmac, Sign or Verify, kept until it's done.
class Fed extends EventEmitter {
	protected readonly data: Uint8Array[] = [];

	public update(data: string | Buffer | Uint8Array, encoding?: string): this {
		const buffer = typeof data === "string"
			? Buffer.from(data)
			: data;

		this.data.push(buffer);

		return this;
	}
}

class Hmac extends Fed {
	private readonly algorithm: string;
	private readonly key: Buffer;

	public constructor(algorithm: string, key: string | Buffer) {
		super();
		this.algorithm = normalizeHashAlgorithm(algorithm);
		this.key = typeof key === "string"
			? Buffer.from(key)
			: key;
	}

	public digest(encoding?: string): string | Buffer {
    // Synchronous fallback - uses simple HMAC approximation
		const combined = concatBuffers(this.data);
		const hash = syncHmac(combined, this.key, this.algorithm);

		return encodeResult(hash, encoding);
	}
}

export function createHmac(algorithm: string, key: string | Buffer): Hmac {
	return new Hmac(algorithm, key);
}

// ============================================================================
// PBKDF2 (Password-Based Key Derivation Function 2)
// ============================================================================

type BinaryLike = string | Buffer | Uint8Array;

// PBKDF2 with callback (Node.js compatible API)
export function pbkdf2(
	password: BinaryLike,
	salt: BinaryLike,
	iterations: number,
	keylen: number,
	digest: string,
	callback: (err: Error | null, derivedKey: Buffer) => void
): void {
	throw new Error("Not yet implemented.");
}

// Synchronous PBKDF2 - Note: Uses a pure JS implementation since WebCrypto is async-only

// For better performance, use the async pbkdf2() function instead
export function pbkdf2Sync(
	password: BinaryLike,
	salt: BinaryLike,
	iterations: number,
	keylen: number,
	digest: string
): Buffer {
	const passwordBuffer = typeof password === "string"
		? Buffer.from(password)
		: password;
	const saltBuffer = typeof salt === "string"
		? Buffer.from(salt)
		: salt;
	const hashAlg = normalizeHashAlgorithm(digest);

  // Determine hash output size
	let hashLen: number;

	if (hashAlg.includes("512")) {
		hashLen = 64;
	} else if (hashAlg.includes("384")) {
		hashLen = 48;
	} else if (hashAlg.includes("1") || hashAlg === "SHA-1") {
		hashLen = 20;
	} else {
		hashLen = 32; // SHA-256 default
	}

  // Pure JS PBKDF2 implementation
	const numBlocks = Math.ceil(keylen / hashLen);
	const derivedKey = new Uint8Array(numBlocks * hashLen);

	for (let blockNum = 1; blockNum <= numBlocks; blockNum++) {
    // U1 = PRF(Password, Salt || INT(blockNum))
		const blockNumBuf = new Uint8Array(4);

		blockNumBuf[0] = (blockNum >>> 24) & 0xFF;
		blockNumBuf[1] = (blockNum >>> 16) & 0xFF;
		blockNumBuf[2] = (blockNum >>> 8) & 0xFF;
		blockNumBuf[3] = blockNum & 0xFF;

		const saltWithBlock = new Uint8Array(saltBuffer.length + 4);

		saltWithBlock.set(saltBuffer);
		saltWithBlock.set(blockNumBuf, saltBuffer.length);

		let chained = syncHmac(saltWithBlock, passwordBuffer, hashAlg);
		const block = new Uint8Array(chained);

    // U2, U3, ... Ui
		for (let iteration = 1; iteration < iterations; iteration++) {
			chained = syncHmac(chained, passwordBuffer, hashAlg);
      // XOR with accumulated block
			for (let index = 0; index < block.length; index++) {
				block[index] ^= chained[index];
			}
		}

		derivedKey.set(block, (blockNum - 1) * hashLen);
	}

	return Buffer.from(derivedKey.slice(0, keylen));
}

// ============================================================================
// Sign and Verify (main functions jose uses)
// ============================================================================

// Calculates and returns a signature for data using the given private key

// This is the one-shot API that jose uses
export function sign(
	algorithm: string | null | undefined,
	data: Buffer | Uint8Array,
	key: KeyLike,
	callback?: (error: Error | null, signature: Buffer) => void
): Buffer | void {
  // Get the actual key material and algorithm
	const keyInfo = extractKeyInfo(key);
	const alg = algorithm || keyInfo.algorithm;

	if (!alg) {
		const error = new Error("Algorithm must be specified");

		if (callback) {
			callback(error, null);

			return;
		}

		throw error;
	}

	if (callback !== undefined || alg !== "Ed25519") {
		throw new Error("Not yet implemented.");
	}

	// (an Ed25519 key signs as Node's does: the key decides the algorithm)
	return Buffer.from(ed25519.sign(data, keyInfo.keyData as Uint8Array));
}

// Verifies the given signature for data using the given key
export function verify(
	algorithm: string | null | undefined,
	data: Buffer | Uint8Array,
	key: KeyLike,
	signature: Buffer | Uint8Array,
	callback?: (error: Error | null, result: boolean) => void
): boolean | void {
	const keyInfo = extractKeyInfo(key);
	const alg = algorithm || keyInfo.algorithm;

	if (!alg) {
		const error = new Error("Algorithm must be specified");

		if (callback) {
			callback(error, false);

			return;
		}

		throw error;
	}

	if (callback !== undefined || alg !== "Ed25519") {
		throw new Error("Not yet implemented.");
	}

	const x = keyInfo.type === "private"
		? ed25519.getPublicKey(keyInfo.keyData as Uint8Array)
		: keyInfo.keyData as Uint8Array;

	return ed25519.verify(signature, data, x);
}

// ============================================================================
// createSign / createVerify (streaming API)
// ============================================================================

class Sign extends Fed {
	// eslint-disable-next-line ts/class-methods-use-this -- Node's API has it as an instance method.
	public sign(privateKey: KeyLike, outputEncoding?: string): Buffer | string {
		throw new Error("Not yet implemented.");
	}
}

class Verify extends Fed {
	// eslint-disable-next-line ts/class-methods-use-this -- Node's API has it as an instance method.
	public verify(publicKey: KeyLike, signature: Buffer | string, signatureEncoding?: string): boolean {
		throw new Error("Not yet implemented.");
	}
}

export function createSign(algorithm: string): Sign {
	throw new Error("Not yet implemented.");
}

export function createVerify(algorithm: string): Verify {
	throw new Error("Not yet implemented.");
}

// ============================================================================
// KeyObject class (for key management)
// ============================================================================

export class KeyObject {
	private readonly _keyData: CryptoKey | Uint8Array;
	private readonly _type: "public" | "private" | "secret";
	// eslint-disable-next-line ts/no-unused-private-class-members -- extractKeyInfo reads it, as key["_algorithm"].
	private readonly _algorithm?: string;
	private readonly _jwk?: JsonWebKey;

	public constructor(type: "public" | "private" | "secret", keyData: CryptoKey | Uint8Array, algorithm?: string, jwk?: JsonWebKey) {
		this._type = type;
		this._keyData = keyData;
		this._algorithm = algorithm;
		this._jwk = jwk;
	}

	public get type(): string {
		return this._type;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API has these as instance methods. */
	public get asymmetricKeyType(): string | undefined {
		throw new Error("Not yet implemented.");
	}

	public get symmetricKeySize(): number | undefined {
		throw new Error("Not yet implemented.");
	}
	/* eslint-enable ts/class-methods-use-this */

	public export(options?: { "type"?: string; "format"?: string }): Buffer | string | JsonWebKey {
		if (options?.format === "jwk" && this._jwk !== undefined) {
			return { ...this._jwk };
		}

		if (this._keyData instanceof Uint8Array) {
			return Buffer.from(this._keyData);
		}

		throw new Error("Cannot export CryptoKey synchronously");
	}
}

// Node's Web Crypto, which is the host's, as a package that reaches for it through node:crypto finds it.
export const webcrypto = globalThis.crypto;
export const { subtle } = globalThis.crypto;

// A key pair now, as Node's: Web Crypto's generateKey is a promise. Only Ed25519's so far, which a test signs a token
// with. (@noble/curves, audited, plain JavaScript, beside @noble/hashes)
export function generateKeyPairSync(type: string): { "publicKey": KeyObject; "privateKey": KeyObject } {
	if (type !== "ed25519") {
		throw new Error(`generateKeyPairSync("${type}") is not yet implemented.`);
	}

	const seed = ed25519.utils.randomSecretKey();
	const x = ed25519.getPublicKey(seed);
	const jwk = {
		"kty": "OKP",
		"crv": "Ed25519",
		"x": Buffer.from(x).toString("base64url")
	};

	return {
		"publicKey": new KeyObject("public", x, "Ed25519", jwk),
		"privateKey": new KeyObject("private", seed, "Ed25519", {
			...jwk,
			"d": Buffer.from(seed).toString("base64url")
		})
	};
}

export function createSecretKey(key: Buffer | string, encoding?: string): KeyObject {
	const keyBuffer = typeof key === "string"
		? Buffer.from(key, encoding as BufferEncoding)
		: key;

	return new KeyObject("secret", keyBuffer);
}

// (an Ed25519 key's public half, from its seed where it's the private one, and its JWK, as Node exports one)
function ed25519Key(type: "public" | "private", keyInfo: KeyInfo): KeyObject {
	const seed = keyInfo.type === "private"
		? keyInfo.keyData as Uint8Array
		: undefined;
	const x = seed === undefined
		? keyInfo.keyData as Uint8Array
		: ed25519.getPublicKey(seed);
	const jwk = {
		"kty": "OKP",
		"crv": "Ed25519",
		"x": Buffer.from(x).toString("base64url")
	};

	return type === "public"
		? new KeyObject("public", x, "Ed25519", jwk)
		: new KeyObject("private", seed, "Ed25519", {
				...jwk,
				"d": Buffer.from(seed).toString("base64url")
			});
}

export function createPublicKey(key: KeyLike): KeyObject {
	const keyInfo = extractKeyInfo(key);

	return keyInfo.algorithm === "Ed25519"
		? ed25519Key("public", keyInfo)
		: new KeyObject("public", keyInfo.keyData, keyInfo.algorithm);
}

export function createPrivateKey(key: KeyLike): KeyObject {
	const keyInfo = extractKeyInfo(key);

	return keyInfo.algorithm === "Ed25519"
		? ed25519Key("private", keyInfo)
		: new KeyObject("private", keyInfo.keyData, keyInfo.algorithm);
}

// ============================================================================
// Utility functions
// ============================================================================

export function timingSafeEqual(one: ArrayBufferView | ArrayBuffer, other: ArrayBufferView | ArrayBuffer): boolean {
	const [first, second] = [one, other].map((each) => (ArrayBuffer.isView(each)
		? new Uint8Array(each.buffer, each.byteOffset, each.byteLength)
		: new Uint8Array(each)));

	if (first.length !== second.length) {
		throw Object.assign(new RangeError("Input buffers must have the same byte length"), { "code": "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH" });
	}

	// (every byte's compared, wherever the first that differs is)
	return first.reduce((differs, byte, at) => differs | (byte ^ second[at]), 0) === 0;
}

export function getCiphers(): string[] {
	throw new Error("Not yet implemented.");
}

export function getHashes(): string[] {
	return ["sha1", "sha256", "sha384", "sha512"];
}

export const constants = {
	"SSL_OP_ALL": 0,
	"RSA_PKCS1_PADDING": 1,
	"RSA_PKCS1_OAEP_PADDING": 4,
	"RSA_PKCS1_PSS_PADDING": 6
};

// ============================================================================
// Internal helpers
// ============================================================================

type KeyLike = string | Buffer | KeyObject | { "key": string | Buffer; "passphrase"?: string } | { "key": JsonWebKey; "format": "jwk" };

interface KeyInfo {
	"keyData": Uint8Array | CryptoKey;
	"algorithm"?: string;
	"type": "public" | "private" | "secret";
	"format": "pem" | "der" | "jwk" | "raw";
}

function normalizeHashAlgorithm(alg: string): string {
	const normalized = alg.toUpperCase().replace(/[^A-Z0-9]/gu, "");

	switch (normalized) {
		case "SHA1": return "SHA-1";
		case "SHA256": return "SHA-256";
		case "SHA384": return "SHA-384";
		case "SHA512": return "SHA-512";
		case "MD5": return "MD5"; // Not supported by WebCrypto
		default: return alg;
	}
}

function extractKeyInfo(key: KeyLike): KeyInfo {
	// (an Ed25519 JWK, as Node's createPrivateKey takes one: its seed, or its public half)
	if (typeof key === "object" && "format" in key && key.format === "jwk") {
		const jwk = key.key;

		if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") {
			throw new Error(`A ${jwk.kty} JWK is not yet implemented.`);
		}

		return {
			"keyData": Buffer.from(jwk.d ?? jwk.x, "base64url"),
			"algorithm": "Ed25519",
			"type": jwk.d === undefined
				? "public"
				: "private",
			"format": "jwk"
		};
	}

	if (key instanceof KeyObject) {
		return {
			"keyData": key["_keyData"],
			"algorithm": key["_algorithm"],
			"type": key["_type"],
			"format": "raw"
		};
	}

	if (typeof key === "object" && "key" in key) {
		return extractKeyInfo(key.key as string | Buffer);
	}

	const keyStr = typeof key === "string"
		? key
		: key.toString();

  // Detect PEM format
	if (keyStr.includes("-----BEGIN")) {
		const isPrivate = keyStr.includes("PRIVATE");
		const isPublic = keyStr.includes("PUBLIC");

    // Extract the base64 content
		const base64 = keyStr
			.replace(/-----BEGIN [^-]+-----/u, "")
			.replace(/-----END [^-]+-----/u, "")
			.replace(/\s/gu, "");

		const keyData = Buffer.from(atob(base64));

    // Try to detect algorithm from key header
		let algorithm: string | undefined;

		if (keyStr.includes("RSA")) {
			algorithm = "RSA-SHA256";
		} else if (keyStr.includes("EC")) {
			algorithm = "ES256";
		} else if (keyStr.includes("ED25519")) {
			algorithm = "Ed25519";
		}

		let type: KeyInfo["type"] = "secret";

		if (isPrivate) {
			type = "private";
		} else if (isPublic) {
			type = "public";
		}

		return {
			"keyData": keyData,
			"algorithm": algorithm,
			"type": type,
			"format": "pem"
		};
	}

  // Raw key data
	const keyData = typeof key === "string"
		? Buffer.from(key)
		: key;

	return {
		"keyData": keyData,
		"type": "secret",
		"format": "raw"
	};
}

function concatBuffers(buffers: Uint8Array[]): Uint8Array {
	const totalLength = buffers.reduce((acc, arr) => acc + arr.length, 0);
	const result = new Uint8Array(totalLength);
	let offset = 0;

	for (const buf of buffers) {
		result.set(buf, offset);
		offset += buf.length;
	}

	return result;
}

function encodeResult(data: Uint8Array, encoding?: string): string | Buffer {
	if (encoding === "hex") {
		return Array.from(data).map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}

	if (encoding === "base64") {
		return btoa(String.fromCharCode(...data));
	}

	return Buffer.from(data);
}

// A digest now, as Node's: Web Crypto's is a promise, and createHash's digest() isn't. (@noble/hashes, audited, plain JavaScript.)
const HASHES = {
	"SHA-1": sha1,
	"SHA-256": sha256,
	"SHA-384": sha384,
	"SHA-512": sha512,
	"MD5": md5
};

function hashOf(algorithm: string): typeof sha1 {
	const hash = HASHES[algorithm as keyof typeof HASHES] as typeof sha1 | undefined;

	if (hash === undefined) {
		throw new Error(`Digest method not supported: ${algorithm}.`);
	}

	return hash;
}

function syncHash(data: Uint8Array, algorithm: string): Uint8Array {
	return hashOf(algorithm)(data);
}

function syncHmac(data: Uint8Array, key: Uint8Array, algorithm: string): Uint8Array {
	return hmac(hashOf(algorithm), key, data);
}

// Argon2, as Node's argon2Sync takes it: a password hashed by the algorithm named, with Node's names for its costs.
interface Argon2Parameters {
	"message": BinaryLike;
	"nonce": BinaryLike;
	"parallelism": number;
	"tagLength": number;
	"memory": number;
	"passes": number;
	"secret"?: BinaryLike;
	"associatedData"?: BinaryLike;
}

const ARGON2 = { "argon2d": argon2d, "argon2i": argon2i, "argon2id": argon2id };

function bytesOf(value: BinaryLike | undefined): Uint8Array | undefined {
	return typeof value === "string"
		? Buffer.from(value)
		: value as Uint8Array | undefined;
}

export function argon2Sync(algorithm: keyof typeof ARGON2, parameters: Argon2Parameters): Buffer {
	const derive = ARGON2[algorithm];

	if (derive === undefined) {
		throw new TypeError(`Invalid argon2 algorithm: ${algorithm}.`);
	}

	return Buffer.from(derive(bytesOf(parameters.message), bytesOf(parameters.nonce), {
		"p": parameters.parallelism,
		"dkLen": parameters.tagLength,
		"m": parameters.memory,
		"t": parameters.passes,
		"key": bytesOf(parameters.secret),
		"personalization": bytesOf(parameters.associatedData)
	}));
}

export function argon2(algorithm: keyof typeof ARGON2, parameters: Argon2Parameters, callback: (error: Error | null, key?: Buffer) => void): void {
	setTimeout(function() {
		try {
			callback(null, argon2Sync(algorithm, parameters));
		} catch (error) {
			callback(error as Error);
		}
	}, 0);
}

// ============================================================================
// Exports
// ============================================================================

export default {
	"randomBytes": randomBytes,
	"randomFillSync": randomFillSync,
	"randomUUID": randomUUID,
	"randomInt": randomInt,
	"getRandomValues": getRandomValues,
	"createHash": createHash,
	"hash": hash,
	"createHmac": createHmac,
	"createSign": createSign,
	"createVerify": createVerify,
	"sign": sign,
	"verify": verify,
	"pbkdf2": pbkdf2,
	"pbkdf2Sync": pbkdf2Sync,
	"argon2": argon2,
	"argon2Sync": argon2Sync,
	"timingSafeEqual": timingSafeEqual,
	"getCiphers": getCiphers,
	"getHashes": getHashes,
	"constants": constants,
	"KeyObject": KeyObject,
	"generateKeyPairSync": generateKeyPairSync,
	"webcrypto": webcrypto,
	"subtle": subtle,
	"createSecretKey": createSecretKey,
	"createPublicKey": createPublicKey,
	"createPrivateKey": createPrivateKey
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// Random bytes fill what they're asked to and nothing beside it, more than a browser fills at once too.
	const filled = randomFillSync(Buffer.alloc(32), 8, 16);

	assert.deepEqual([filled.subarray(0, 8), filled.subarray(24)], [Buffer.alloc(8), Buffer.alloc(8)]);
	assert.notDeepEqual(filled.subarray(8, 24), Buffer.alloc(16));
	assert.notDeepEqual(randomBytes(100_000).subarray(-16), Buffer.alloc(16));
	const node = await import("node:crypto");

	// Two are the same by their bytes, whatever kind each is, and can't be compared at different lengths, as Node's.
	for (const { "timingSafeEqual": same } of [node, { "timingSafeEqual": timingSafeEqual }]) {
		assert.equal(same(Buffer.from("secret"), new TextEncoder().encode("secret")), true);
		assert.equal(same(Buffer.from("secret"), Buffer.from("secres")), false);
		assert.throws(() => same(Buffer.from("a"), Buffer.from("ab")), { "name": "RangeError", "code": "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH" });
	}

	// A random integer is every one from the first up to the last, which it never is.
	assert.deepEqual([...new Set(Array.from({ "length": 500 }, () => randomInt(-2, 2)))].sort((a, b) => a - b), [-2, -1, 0, 1]);
	assert.equal(await new Promise((resolve) => {
		randomInt(1, (_error, n) => {
			resolve(n);
		});
	}), 0);
	assert.throws(() => randomInt(3, 3), { "code": "ERR_OUT_OF_RANGE" });

	// An Argon2 hash is Node's own, the API's passwords' among them (its password-hash.ts, at OWASP's baseline).
	const argon = {
		"message": "correct horse battery staple",
		"nonce": Buffer.from("3f2a9c1d3f2a9c1d", "hex"),
		"parallelism": 1,
		"tagLength": 32,
		"memory": 19_456,
		"passes": 2
	};
	const nodeArgon2 = (node as unknown as { "argon2Sync": typeof argon2Sync }).argon2Sync;

	assert.equal(argon2Sync("argon2id", argon).toString("hex"), Buffer.from(nodeArgon2("argon2id", argon)).toString("hex"));

	// A digest is Node's own, each algorithm's: git's object ids are SHA-1s of their content (F-33's GitHub stands in so).
	for (const algorithm of [
		"sha1",
		"sha256",
		"sha384",
		"sha512",
		"md5"
	]) {
		for (const text of [
			"",
			"abc",
			"blob 6\0hello\n",
			"x".repeat(1000)
		]) {
			assert.equal(createHash(algorithm).update(text).digest("hex"), node.createHash(algorithm).update(text).digest("hex"), `${algorithm} of ${JSON.stringify(text.slice(0, 12))}`);
			assert.equal(hash(algorithm, text), node.hash(algorithm, text), `${algorithm} in one call of ${JSON.stringify(text.slice(0, 12))}`);
			assert.equal(createHmac(algorithm, "key").update(text).digest("hex"), node.createHmac(algorithm, "key").update(text).digest("hex"), `${algorithm} HMAC of ${JSON.stringify(text.slice(0, 12))}`);
		}
	}

	assert.equal(pbkdf2Sync("password", "salt", 2, 32, "sha256").toString("hex"), node.pbkdf2Sync("password", "salt", 2, 32, "sha256").toString("hex"));
	assert.throws(() => createHash("whirlpool").update("a").digest(), /not supported/u);

	// An Ed25519 pair is one Node's own crypto takes as a JWK: what its private half signs, its public half verifies.
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const keyOf = (key: KeyObject) => ({
		"key": key.export({ "format": "jwk" }) as JsonWebKey,
		"format": "jwk" as const
	});
	const signed = node.sign(undefined, Buffer.from("signed"), node.createPrivateKey(keyOf(privateKey)));

	assert.equal(node.verify(undefined, Buffer.from("signed"), node.createPublicKey(keyOf(publicKey)), signed), true);

	// And this crypto takes it as a JWK too, as the test above runs in the editor, where Node's crypto is this one: what it
	// signs is what Node's signs, and it verifies Node's signature, with the public half or the private one.
	const ours = sign(undefined, Buffer.from("signed"), createPrivateKey(keyOf(privateKey))) as Buffer;

	assert.equal(ours.toString("hex"), signed.toString("hex"));
	assert.deepEqual([
		verify(undefined, Buffer.from("signed"), createPublicKey(keyOf(publicKey)), signed),
		verify(undefined, Buffer.from("signed"), createPublicKey(keyOf(privateKey)), signed),
		verify(undefined, Buffer.from("unsigned"), createPublicKey(keyOf(publicKey)), signed)
	], [true, true, false]);
}
