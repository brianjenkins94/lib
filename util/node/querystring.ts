// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

/* eslint-disable no-plusplus, no-labels, no-multi-assign -- Node's own hot loops, kept as Node writes them, so the port can be read against Node's */

// SOURCE: https://github.com/nodejs/node/blob/v24.23.0/lib/querystring.js
// SOURCE: https://github.com/nodejs/node/blob/v24.23.0/lib/internal/querystring.js

import { ErrInvalidUri, isEntry } from "./internal";

export const hexTable = new Array(256);
for (let i = 0; i < 256; ++i) {
	hexTable[i] = "%"
		+ ((i < 16
			? "0"
			: "")
		+ i.toString(16)).toUpperCase();
}

export const isHexTable = Int8Array.from({ "length": 256 }, (_, code) => (/[0-9A-F]/iu.test(String.fromCharCode(code))
	? 1
	: 0));

export function encodeStr(str, noEscapeTable, hexTable) {
	const len = str.length;

	if (len === 0) { return ""; }

	let out = "";
	let lastPos = 0;
	let i = 0;

	outer:
	for (; i < len; i++) {
		let c = str.charCodeAt(i);

    // ASCII
		while (c < 0x80) {
			if (noEscapeTable[c] !== 1) {
				if (lastPos < i) { out += str.slice(lastPos, i); }
				lastPos = i + 1;
				out += hexTable[c];
			}

			if (++i === len) { break outer; }

			c = str.charCodeAt(i);
		}

		if (lastPos < i) { out += str.slice(lastPos, i); }

    // Multi-byte characters ...
		if (c < 0x800) {
			lastPos = i + 1;
			out += hexTable[0xC0 | (c >> 6)]
				+ hexTable[0x80 | (c & 0x3F)];
			continue;
		}

		if (c < 0xD800 || c >= 0xE000) {
			lastPos = i + 1;
			out += hexTable[0xE0 | (c >> 12)]
				+ hexTable[0x80 | ((c >> 6) & 0x3F)]
				+ hexTable[0x80 | (c & 0x3F)];
			continue;
		}

    // Surrogate pair
		++i;

    // This branch should never happen because all URLSearchParams entries
    // should already be converted to USVString. But, included for
    // completion's sake anyway.
		if (i >= len) { throw new ErrInvalidUri(); }

		const c2 = str.charCodeAt(i) & 0x3FF;

		lastPos = i + 1;
		c = 0x10000 + (((c & 0x3FF) << 10) | c2);
		out += hexTable[0xF0 | (c >> 18)]
			+ hexTable[0x80 | ((c >> 12) & 0x3F)]
			+ hexTable[0x80 | ((c >> 6) & 0x3F)]
			+ hexTable[0x80 | (c & 0x3F)];
	}

	if (lastPos === 0) { return str; }
	if (lastPos < len) { return out + str.slice(lastPos); }

	return out;
}

const QueryString = {
	"unescapeBuffer": unescapeBuffer,
  // `unescape()` is a JS global, so we need to use a different local name
	"unescape": qsUnescape,

  // `escape()` is a JS global, so we need to use a different local name
	"escape": qsEscape,

	"stringify": stringify,
	"encode": stringify,

	"parse": parse,
	"decode": parse
};

const unhexTable = Int8Array.from({ "length": 256 }, (_, code) => (/[0-9A-F]/iu.test(String.fromCharCode(code))
	? Number.parseInt(String.fromCharCode(code), 16)
	: -1));

function unescapeBuffer(s, decodeSpaces?) {
  // No encoded bytes: latin1-copy the string without walking %XX.
	if (!s.includes("%")) {
		if (!decodeSpaces || !s.includes("+")) { return Buffer.from(s, "latin1"); }
	}

	const out = Buffer.allocUnsafe(s.length);
	let index = 0;
	let outIndex = 0;
	let currentChar;
	let nextChar;
	let hexHigh;
	let hexLow;
	const maxLength = s.length - 2;
  // Flag to know if some hex chars have been decoded
	let hasHex = false;

	while (index < s.length) {
		currentChar = s.charCodeAt(index);
		if (currentChar === 43 /* '+' */ && decodeSpaces) {
			out[outIndex++] = 32; // ' '
			index++;
			continue;
		}

		if (currentChar === 37 /* '%' */ && index < maxLength) {
			currentChar = s.charCodeAt(++index);
			hexHigh = unhexTable[currentChar];
			if (!(hexHigh >= 0)) {
				out[outIndex++] = 37; // '%'
				continue;
			} else {
				nextChar = s.charCodeAt(++index);
				hexLow = unhexTable[nextChar];
				if (!(hexLow >= 0)) {
					out[outIndex++] = 37; // '%'
					index--;
				} else {
					hasHex = true;
					currentChar = hexHigh * 16 + hexLow;
				}
			}
		}

		out[outIndex++] = currentChar;
		index++;
	}

	return hasHex
		? out.slice(0, outIndex)
		: out;
}

function qsUnescape(s, decodeSpaces?) {
	try {
		return decodeURIComponent(s);
	} catch {
		return QueryString.unescapeBuffer(s, decodeSpaces).toString();
	}
}

// These characters do not need escaping when generating query strings:
// ! - . _ ~
// ' ( ) *
// digits
// alpha (uppercase)
// alpha (lowercase)
const noEscape = Int8Array.from({ "length": 128 }, (_, code) => (/[!'()*\-.\w~]/u.test(String.fromCharCode(code))
	? 1
	: 0));

function qsEscape(str) {
	if (typeof str !== "string") {
		if (typeof str === "object") { str = String(str); } else { str += ""; }
	}

	return encodeStr(str, noEscape, hexTable);
}

function stringifyPrimitive(v) {
	if (typeof v === "string") { return v; }
	if (typeof v === "number" && Number.isFinite(v)) { return "" + v; }
	if (typeof v === "bigint") { return "" + v; }
	if (typeof v === "boolean") { return v ? "true" : "false"; }

	return "";
}

function encodeStringified(v, encode) {
	if (typeof v === "string") {
		return (v.length
			? encode(v)
			: "");
	}

	if (typeof v === "number" && Number.isFinite(v)) {
    // Values >= 1e21 automatically switch to scientific notation which requires
    // escaping due to the inclusion of a '+' in the output
		return (Math.abs(v) < 1e21
			? "" + v
			: encode("" + v));
	}

	if (typeof v === "bigint") { return "" + v; }
	if (typeof v === "boolean") { return v ? "true" : "false"; }

	return "";
}

function encodeStringifiedCustom(v, encode) {
	return encode(stringifyPrimitive(v));
}

function stringify(obj, sep?, eq?, options?) {
	sep ||= "&";
	eq ||= "=";

	let encode = QueryString.escape;

	if (options && typeof options.encodeURIComponent === "function") {
		encode = options.encodeURIComponent;
	}

	const convert =
		(encode === qsEscape
			? encodeStringified
			: encodeStringifiedCustom);

	if (obj !== null && typeof obj === "object") {
		const keys = Object.keys(obj);
		const len = keys.length;
		let fields = "";

		for (let i = 0; i < len; ++i) {
			const k = keys[i];
			const v = obj[k];
			let ks = convert(k, encode);

			ks += eq;

			if (Array.isArray(v)) {
				const vlen = v.length;

				if (vlen === 0) { continue; }
				if (fields) { fields += sep; }
				for (let j = 0; j < vlen; ++j) {
					if (j) { fields += sep; }
					fields += ks;
					fields += convert(v[j], encode);
				}
			} else {
				if (fields) { fields += sep; }
				fields += ks;
				fields += convert(v, encode);
			}
		}

		return fields;
	}

	return "";
}

function charCodes(str) {
	if (str.length === 0) { return []; }
	if (str.length === 1) {
		return [
			str.charCodeAt(0)
		];
	}

	const ret = new Array(str.length);

	for (let i = 0; i < str.length; ++i) { ret[i] = str.charCodeAt(i); }

	return ret;
}

const defSepCodes = [38]; // &
const defEqCodes = [61]; // =

function addKeyVal(obj, key, value, keyEncoded, valEncoded, decode) {
	if (key.length > 0 && keyEncoded) { key = decodeStr(key, decode); }
	if (value.length > 0 && valEncoded) { value = decodeStr(value, decode); }

	if (obj[key] === undefined) {
		obj[key] = value;
	} else {
		const curValue = obj[key];

    // A simple Array-specific property check is enough here to
    // distinguish from a string value and is faster and still safe
    // since we are generating all of the values being assigned.
		if (curValue.pop) { curValue[curValue.length] = value; } else { obj[key] = [curValue, value]; }
	}
}

function parseAmpEq(qs, obj) {
	let pairs = 1000;
	let lastPos = 0;
	let eqPos = -1;
	let key = "";
	let value = "";
	let keyEncoded = false;
	let valEncoded = false;
	let encodeCheck = 0;
	const plusChar = " ";
	const len = qs.length;

	for (let i = 0; i < len; ++i) {
		const code = qs.charCodeAt(i);

		if (code === 38) { // '&'
			const end = i;

			if (eqPos === -1) {
				if (lastPos < end) { key += qs.slice(lastPos, end); } else if (key.length === 0) {
					if (--pairs === 0) { return obj; }
					lastPos = i + 1;
					encodeCheck = 0;
					continue;
				}
			} else if (lastPos < end) {
				value += qs.slice(lastPos, end);
			}

			addKeyVal(obj, key, value, keyEncoded, valEncoded, qsUnescape);

			if (--pairs === 0) { return obj; }
			keyEncoded = false;
			valEncoded = false;
			key = "";
			value = "";
			encodeCheck = 0;
			lastPos = i + 1;
			eqPos = -1;
			continue;
		}

		if (eqPos === -1) {
			if (code === 61) { // '='
				if (lastPos < i) { key += qs.slice(lastPos, i); }
				encodeCheck = 0;
				lastPos = i + 1;
				eqPos = i;
				continue;
			}

			if (!keyEncoded) {
				if (code === 37) {
					encodeCheck = 1;
				} else if (encodeCheck > 0) {
					if (isHexTable[code] === 1) {
						if (++encodeCheck === 3) { keyEncoded = true; }
					} else {
						encodeCheck = 0;
					}
				}
			}

			if (code === 43) {
				if (lastPos < i) { key += qs.slice(lastPos, i); }
				key += plusChar;
				lastPos = i + 1;
			}

			continue;
		}

		if (code === 43) {
			if (lastPos < i) { value += qs.slice(lastPos, i); }
			value += plusChar;
			lastPos = i + 1;
		} else if (!valEncoded) {
			if (code === 37) {
				encodeCheck = 1;
			} else if (encodeCheck > 0) {
				if (isHexTable[code] === 1) {
					if (++encodeCheck === 3) { valEncoded = true; }
				} else {
					encodeCheck = 0;
				}
			}
		}
	}

	if (lastPos < len) {
		if (eqPos === -1) { key += qs.slice(lastPos); } else { value += qs.slice(lastPos); }
	} else if (eqPos === -1 && key.length === 0) {
		return obj;
	}

	addKeyVal(obj, key, value, keyEncoded, valEncoded, qsUnescape);

	return obj;
}

function parse(qs, sep?, eq?, options?) {
	const obj = { "__proto__": null };

	if (typeof qs !== "string" || qs.length === 0) {
		return obj;
	}

  // Default '&' / '=' / unescape: single-char scanner, no sep/eq arrays.
	if ((sep === undefined || sep === "&")
		&& (eq === undefined || eq === "=")
		&& QueryString.unescape === qsUnescape
		&& (!options
			|| (options.maxKeys === undefined
				&& options.decodeURIComponent === undefined))) {
		return parseAmpEq(qs, obj);
	}

	const sepCodes = (!sep
		? defSepCodes
		: charCodes(String(sep)));
	const eqCodes = (!eq
		? defEqCodes
		: charCodes(String(eq)));
	const sepLen = sepCodes.length;
	const eqLen = eqCodes.length;

	let pairs = 1000;

	if (options && typeof options.maxKeys === "number") {
    // -1 is used in place of a value like Infinity for meaning
    // "unlimited pairs" because of additional checks V8 (at least as of v5.4)
    // has to do when using variables that contain values like Infinity. Since
    // `pairs` is always decremented and checked explicitly for 0, -1 works
    // effectively the same as Infinity, while providing a significant
    // performance boost.
		pairs = (options.maxKeys > 0
			? options.maxKeys
			: -1);
	}

	let decode = QueryString.unescape;

	if (options && typeof options.decodeURIComponent === "function") {
		decode = options.decodeURIComponent;
	}

	const customDecode = (decode !== qsUnescape);

	let lastPos = 0;
	let sepIdx = 0;
	let eqIdx = 0;
	let key = "";
	let value = "";
	let keyEncoded = customDecode;
	let valEncoded = customDecode;
	const plusChar = (customDecode ? "%20" : " ");
	let encodeCheck = 0;

	for (let i = 0; i < qs.length; ++i) {
		const code = qs.charCodeAt(i);

    // Try matching key/value pair separator (e.g. '&')
		if (code === sepCodes[sepIdx]) {
			if (++sepIdx === sepLen) {
        // Key/value pair separator match!
				const end = i - sepIdx + 1;

				if (eqIdx < eqLen) {
          // We didn't find the (entire) key/value separator
					if (lastPos < end) {
            // Treat the substring as part of the key instead of the value
						key += qs.slice(lastPos, end);
					} else if (key.length === 0) {
            // We saw an empty substring between separators
						if (--pairs === 0) { return obj; }
						lastPos = i + 1;
						sepIdx = eqIdx = 0;
						continue;
					}
				} else if (lastPos < end) {
					value += qs.slice(lastPos, end);
				}

				addKeyVal(obj, key, value, keyEncoded, valEncoded, decode);

				if (--pairs === 0) { return obj; }
				keyEncoded = valEncoded = customDecode;
				key = value = "";
				encodeCheck = 0;
				lastPos = i + 1;
				sepIdx = eqIdx = 0;
			}
		} else {
			sepIdx = 0;
      // Try matching key/value separator (e.g. '=') if we haven't already
			if (eqIdx < eqLen) {
				if (code === eqCodes[eqIdx]) {
					if (++eqIdx === eqLen) {
            // Key/value separator match!
						const end = i - eqIdx + 1;

						if (lastPos < end) { key += qs.slice(lastPos, end); }
						encodeCheck = 0;
						lastPos = i + 1;
					}

					continue;
				} else {
					eqIdx = 0;
					if (!keyEncoded) {
            // Try to match an (valid) encoded byte once to minimize unnecessary
            // calls to string decoding functions
						if (code === 37/* % */) {
							encodeCheck = 1;
							continue;
						} else if (encodeCheck > 0) {
							if (isHexTable[code] === 1) {
								if (++encodeCheck === 3) { keyEncoded = true; }
								continue;
							} else {
								encodeCheck = 0;
							}
						}
					}
				}

				if (code === 43/* + */) {
					if (lastPos < i) { key += qs.slice(lastPos, i); }
					key += plusChar;
					lastPos = i + 1;
				}

        // Don't let key characters affect value encoding.
				continue;
			}

			if (code === 43/* + */) {
				if (lastPos < i) { value += qs.slice(lastPos, i); }
				value += plusChar;
				lastPos = i + 1;
			} else if (!valEncoded) {
        // Try to match an (valid) encoded byte (once) to minimize unnecessary
        // calls to string decoding functions
				if (code === 37/* % */) {
					encodeCheck = 1;
				} else if (encodeCheck > 0) {
					if (isHexTable[code] === 1) {
						if (++encodeCheck === 3) { valEncoded = true; }
					} else {
						encodeCheck = 0;
					}
				}
			}
		}
	}

  // Deal with any leftover key or value data
	if (lastPos < qs.length) {
		if (eqIdx < eqLen) { key += qs.slice(lastPos); } else if (sepIdx < sepLen) { value += qs.slice(lastPos); }
	} else if (eqIdx === 0 && key.length === 0) {
    // We ended on an empty substring
		return obj;
	}

	addKeyVal(obj, key, value, keyEncoded, valEncoded, decode);

	return obj;
}

function decodeStr(s, decoder) {
	try {
		return decoder(s);
	} catch {
		return QueryString.unescape(s, true);
	}
}

export { parse as decode, stringify as encode, qsEscape as escape, parse, stringify, qsUnescape as unescape, unescapeBuffer };

export default QueryString;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle, in node:process's import cycle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const node = await import("node:querystring");

		// (each call runs on Node's querystring and on this port, and what each gives must be the same)
		const alike = (call: (querystring: typeof QueryString) => unknown) => {
			assert.deepEqual(call(QueryString), call(node as unknown as typeof QueryString));
		};

		alike((querystring) => querystring.parse("a=1&a=2&b=x%20y+z&c&=d&e=%E2%82%AC&f=%zz"));
		alike((querystring) => querystring.parse("a:1;b:2", ";", ":"));
		alike((querystring) => querystring.parse("a=1&b=2&c=3", null, null, { "maxKeys": 2 }));
		alike((querystring) => querystring.stringify({
			"a": [1, "two"],
			"b": "x y&z€",
			"c": true,
			"d": null,
			"e": undefined,
			"f": 1e21,
			"g": Number.NaN
		}));
		alike((querystring) => querystring.stringify({ "a": "b" }, ";", ":"));
		alike((querystring) => [
			querystring.escape("a b/ü😀"),
			querystring.unescape("a%20b+c%2"),
			querystring.unescape("a+b", true)
		]);
		alike((querystring) => [
			...querystring.unescapeBuffer("%41%zz%e2%82%ac")
		]);

		// (every ASCII character, through each table: what passes unescaped, and what reads as hex)
		const ascii = String.fromCharCode(...Array.from({ "length": 128 }, (_, code) => code));

		alike((querystring) => querystring.escape(ascii));
		alike((querystring) => [...ascii].map((char) => querystring.unescape(`%${char}A%A${char}`)));
		alike((querystring) => [...ascii].map((char) => querystring.parse(`%${char}A=%A${char}`)));
	})();
}
