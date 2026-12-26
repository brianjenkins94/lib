// The keys a terminal sends, a sequence of characters each, as Node 24's readline tells of them: a stream's "keypress",
// with the text the key types, if it's text, and what the key is.
import type { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

export interface Key { "sequence"?: string; "name"?: string; "ctrl"?: boolean; "meta"?: boolean; "shift"?: boolean; "code"?: string }

// (what hears whether the keys that come together are done, so that a tab among pasted text isn't a completion)
export interface Listening { "completes": boolean; "escapeCodeTimeout": number }

const ESCAPE = "\u001B";
const ESCAPE_MS = 500;

const watched = new WeakSet<object>();

const NAMES: Record<string, string[]> = {
	"up": ["OA", "[A", "Oa", "[a"],
	"down": ["OB", "[B", "Ob", "[b"],
	"right": ["OC", "[C", "Oc", "[c"],
	"left": ["OD", "[D", "Od", "[d"],
	"clear": ["OE", "[E", "Oe", "[e", "[5^"],
	"end": ["OF", "[F", "[4~", "[8~", "[8$", "[8^"],
	"home": ["OH", "[H", "[1~", "[7~", "[7$", "[7^"],
	"insert": ["[2~", "[2$", "[2^"],
	"delete": ["[3~", "[3$", "[3^"],
	"pageup": ["[5~", "[[5~", "[5$"],
	"pagedown": ["[6~", "[[6~", "[6$", "[6^"],
	"tab": ["[Z"],
	"f1": ["OP", "[P", "[11~", "[[A"],
	"f2": ["OQ", "[Q", "[12~", "[[B"],
	"f3": ["OR", "[R", "[13~", "[[C"],
	"f4": ["OS", "[S", "[14~", "[[D"],
	"f5": ["[15~", "[[E"],
	"f6": ["[17~"],
	"f7": ["[18~"],
	"f8": ["[19~"],
	"f9": ["[20~"],
	"f10": ["[21~"],
	"f11": ["[23~"],
	"f12": ["[24~"],
	"paste-start": ["[200~"],
	"paste-end": ["[201~"]
};

const NAMED = new Map(Object.entries(NAMES).flatMap(([name, codes]) => codes.map((code) => [code, name] as const)));

// (rxvt's own codes for a key with shift, and with ctrl)
const SHIFTED = /^(?:\[[a-eZ]|\[[235678]\$)$/u;
const CONTROLLED = /^(?:O[a-e]|\[[235678]\^)$/u;

const PLAIN: Record<string, string> = {
	"\r": "return",
	"\n": "enter",
	"\t": "tab",
	"\b": "backspace",
	"\u007F": "backspace",
	[ESCAPE]: "escape",
	" ": "space"
};

const digit = (character: string) => /^\d$/u.test(character);

function coded(code: string, modifier: number): Omit<Key, "sequence"> {
	return {
		"name": NAMED.get(code) ?? "undefined",
		"ctrl": (modifier & 4) !== 0 || CONTROLLED.test(code),
		"meta": (modifier & 10) !== 0,
		"shift": (modifier & 1) !== 0 || SHIFTED.test(code),
		"code": code
	};
}

function plain(character: string, escaped: boolean): Omit<Key, "sequence"> {
	const key = { "name": undefined as string | undefined, "ctrl": false, "meta": escaped, "shift": false };

	if (PLAIN[character] !== undefined) {
		return { ...key, "name": PLAIN[character] };
	}

	if (!escaped && character !== "" && character <= "\u001A") {
		return { ...key, "name": String.fromCharCode(character.charCodeAt(0) + 96), "ctrl": true };
	}

	if (/^[0-9A-Za-z]$/u.test(character)) {
		return { ...key, "name": character.toLowerCase(), "shift": /^[A-Z]$/u.test(character) };
	}

	return character === ""
		? { ...key, "name": "escape" }
		: key;
}

// A character at a time, each key told once its last has come. (an empty one ends an escape nothing came after)
function* keys(tell: (text: string | undefined, key: Key) => void): Generator<undefined, never, string> {
	while (true) {
		let character = yield;
		let sequence = character;
		const escaped = character === ESCAPE;

		if (escaped) {
			character = yield;
			sequence += character;

			if (character === ESCAPE) {
				character = yield;
				sequence += character;
			}
		}

		let key: Omit<Key, "sequence">;

		if (escaped && character === "O") {
			let modifier = 0;

			character = yield;
			sequence += character;

			if (digit(character)) {
				modifier = Number(character) - 1;
				character = yield;
				sequence += character;
			}

			key = coded("O" + character, modifier);
		} else if (escaped && character === "[") {
			let code = "[";

			character = yield;
			sequence += character;

			if (character === "[") {
				code += "[";
				character = yield;
				sequence += character;
			}

			const from = sequence.length - 1;

			for (let count = 0; count < 3 && digit(character); count += 1) {
				character = yield;
				sequence += character;
			}

			if (character === ";") {
				character = yield;
				sequence += character;

				if (digit(character)) {
					sequence += yield;
				}
			}

			const command = sequence.slice(from);
			const numbered = /^(\d\d?)(?:;(\d))?([$^~])$/u.exec(command);
			const lettered = /^(?:(?:\d;)?(\d))?([A-Za-z])$/u.exec(command);

			if (numbered !== null) {
				key = coded(code + numbered[1] + numbered[3], Number(numbered[2] ?? 1) - 1);
			} else if (lettered === null) {
				key = coded(code + command, 0);
			} else {
				key = coded(code + lettered[2], Number(lettered[1] ?? 1) - 1);
			}
		} else {
			key = plain(character, escaped);
		}

		tell(escaped
			? undefined
			: sequence, { "sequence": sequence, ...key });
	}
}

export function emitKeypressEvents(stream: EventEmitter, listening?: Listening): void {
	if (watched.has(stream)) {
		return;
	}

	watched.add(stream);

	const decoder = new StringDecoder("utf8");
	const reading = keys((text, key) => {
		stream.emit("keypress", text, key);
	});
	let escaping: ReturnType<typeof setTimeout> | undefined;

	reading.next();

	const heard = (data: Uint8Array | string) => {
		if (stream.listenerCount("keypress") === 0) {
			stream.off("data", heard);
			stream.on("newListener", added);

			return;
		}

		const characters = [...decoder.write(data)];

		if (characters.length > 0) {
			clearTimeout(escaping);
		}

		for (const [index, character] of characters.entries()) {
			const last = index === characters.length - 1;

			if (listening !== undefined) {
				listening.completes = last;
			}

			reading.next(character);

			// (an escape alone, or the start of a key whose rest is still to come)
			if (last && character === ESCAPE) {
				escaping = setTimeout(function() {
					reading.next("");
				}, listening?.escapeCodeTimeout ?? ESCAPE_MS);
			}
		}
	};

	function added(event: string | symbol) {
		if (event === "keypress") {
			stream.on("data", heard);
			stream.off("newListener", added);
		}
	}

	if (stream.listenerCount("keypress") > 0) {
		stream.on("data", heard);
	} else {
		stream.on("newListener", added);
	}
}
