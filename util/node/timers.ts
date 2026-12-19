import { isEntry } from "./internal";

// Node's timers, on a browser's: setImmediate runs its callback once what's running now and its promises are done, as a
// message posted to itself, which runs on the next turn, where a timer of 0 is held back 4 ms once nested.
const waiting = new Map<number, () => void>();
let channel: MessageChannel | undefined;
let posted = 0;

// (in Node a listening port keeps the process going: only while an immediate waits, as Node's own do)
function listening(on: boolean): void {
	const port = channel?.port1 as unknown as { "ref"?: () => void; "unref"?: () => void } | undefined;

	if (on) {
		port?.ref?.();
	} else {
		port?.unref?.();
	}
}

function forget(id: number): void {
	waiting.delete(id);

	if (waiting.size === 0) {
		listening(false);
	}
}

class Immediate {
	private readonly id: number;

	// (a page has no event loop to keep alive, so this is only what ref and unref last said)
	private referenced = true;

	public constructor(callback: (...values: unknown[]) => void, values: unknown[]) {
		posted += 1;
		this.id = posted;
		waiting.set(this.id, () => {
			Reflect.apply(callback, undefined, values);
		});

		if (channel === undefined) {
			channel = new MessageChannel();
			channel.port1.onmessage = function({ data }: MessageEvent<number>) {
				const run = waiting.get(data);

				forget(data);
				run?.();
			};
		}

		listening(true);
		channel.port2.postMessage(this.id);
	}

	public ref(): this {
		this.referenced = true;

		return this;
	}

	public unref(): this {
		this.referenced = false;

		return this;
	}

	public hasRef(): boolean {
		return this.referenced;
	}

	public [Symbol.dispose](): void {
		forget(this.id);
	}
}

export function setImmediate(callback: (...values: unknown[]) => void, ...values: unknown[]): Immediate {
	return new Immediate(callback, values);
}

export function clearImmediate(immediate: Immediate | undefined): void {
	immediate?.[Symbol.dispose]();
}

export const { clearInterval, clearTimeout, setInterval, setTimeout } = {
	"clearInterval": globalThis.clearInterval.bind(globalThis),
	"clearTimeout": globalThis.clearTimeout.bind(globalThis),
	"setInterval": globalThis.setInterval.bind(globalThis),
	"setTimeout": globalThis.setTimeout.bind(globalThis)
};

export default {
	"clearImmediate": clearImmediate,
	"clearInterval": clearInterval,
	"clearTimeout": clearTimeout,
	"setImmediate": setImmediate,
	"setInterval": setInterval,
	"setTimeout": setTimeout
};

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const ran: unknown[] = [];

		// An immediate runs after what's running and its promises, with its values, and a cleared one doesn't. (Waiting
		// on the last one also checks the process is kept going for it, and let go after: else this never ends.)
		setImmediate((...values) => ran.push(...values), "a", "b");
		clearImmediate(setImmediate(() => ran.push("cleared")));
		queueMicrotask(() => ran.push("promise"));
		ran.push("now");
		await new Promise((resolve) => {
			setImmediate(resolve);
		});
		assert.deepEqual(ran, ["now", "promise", "a", "b"]);

		// A hundred nested immediates aren't held back 4 ms each, as nested timers of 0 are.
		const start = performance.now();

		await new Promise<void>((resolve) => {
			let left = 100;

			setImmediate(function next() {
				left -= 1;

				if (left === 0) {
					resolve();
				} else {
					setImmediate(next);
				}
			});
		});
		assert.ok(performance.now() - start < 200);
	})();
}
