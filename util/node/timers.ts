import { isEntry } from "./internal";

// Node's timers, on a browser's: setImmediate runs its callback once what's running now and its promises are done, as a
// timer of 0 does.
class Immediate {
	private readonly timeout: ReturnType<typeof globalThis.setTimeout>;

	// (a page has no event loop to keep alive, so this is only what ref and unref last said)
	private referenced = true;

	public constructor(callback: (...values: unknown[]) => void, values: unknown[]) {
		this.timeout = globalThis.setTimeout(callback, 0, ...values);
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
		globalThis.clearTimeout(this.timeout);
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

		// An immediate runs after what's running and its promises, with its values, and a cleared one doesn't.
		setImmediate((...values) => ran.push(...values), "a", "b");
		clearImmediate(setImmediate(() => ran.push("cleared")));
		queueMicrotask(() => ran.push("promise"));
		ran.push("now");
		await new Promise((resolve) => {
			globalThis.setTimeout(resolve, 20);
		});
		assert.deepEqual(ran, ["now", "promise", "a", "b"]);
	})();
}
