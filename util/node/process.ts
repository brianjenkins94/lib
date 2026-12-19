import { isEntry } from "./internal";

// A stand-in for Node's process, for the bundled code that reads one without checking it's there: util/env's platform
// and env, zlib's nextTick and emitWarning, path's cwd, juvy's argv. It isn't Node's process, though code that checks
// for one finds it, since a bundle's `typeof process` is this too: with no versions.node, nothing takes it for Node.

// (a process the page already has, as a run's worker gives its program, keeps its own env)
const env: Record<string, string | undefined> = new Proxy({}, {
	"get": (own, name) => Reflect.get(Reflect.get(globalThis, "process")?.env ?? own, name),
	"set": (own, name, value) => Reflect.set(Reflect.get(globalThis, "process")?.env ?? own, name, value),
	"has": (own, name) => Reflect.has(Reflect.get(globalThis, "process")?.env ?? own, name),
	"deleteProperty": (own, name) => Reflect.deleteProperty(Reflect.get(globalThis, "process")?.env ?? own, name),
	"ownKeys": (own) => Reflect.ownKeys(Reflect.get(globalThis, "process")?.env ?? own),
	"getOwnPropertyDescriptor": (own, name) => Reflect.getOwnPropertyDescriptor(Reflect.get(globalThis, "process")?.env ?? own, name)
});

function nextTick(callback: (...values: unknown[]) => void, ...values: unknown[]): void {
	queueMicrotask(() => {
		callback(...values);
	});
}

function emitWarning(warning: string | Error, type?: string, code?: string): void {
	console.warn([code, type ?? "Warning"].filter((part) => part !== undefined).join(" ") + ":", warning instanceof Error
		? warning.message
		: warning);
}

const process = {
	"argv": [] as string[],
	"cwd": () => "/",
	"emitWarning": emitWarning,
	"env": env,
	"nextTick": nextTick,
	"platform": ""
};

export default process;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

		// A run's own env is read and written through, as a program's worker has one.
		assert.equal(env["PATH"], Reflect.get(globalThis, "process").env["PATH"]);

		// nextTick runs its callback with its values, after what's running now.
		const ran: unknown[] = [];

		nextTick((...values) => ran.push(...values), 1, 2);
		ran.push(0);
		await Promise.resolve();
		assert.deepEqual(ran, [0, 1, 2]);
	})();
}
