import { isEntry } from "./internal";

// A browser's vm: code runs in the page's own realm, as an indirect eval runs it, and a new context is the names a
// function around the code is given, not a realm of its own.

export function runInThisContext(code: string) {
	// eslint-disable-next-line no-eval -- running code is what vm is for
	return (0, eval)(code) as unknown;
}

export function runInNewContext(code: string, context: object = {}) {
	// eslint-disable-next-line no-new-func, ts/no-implied-eval -- running code is what vm is for
	return new Function(...Object.keys(context), `return eval(${JSON.stringify(code)})`)(...Object.values(context)) as unknown;
}

export class Script {
	readonly #code: string;

	public constructor(code: string) {
		this.#code = code;
	}

	public runInNewContext(context?: object) {
		return runInNewContext(this.#code, context);
	}
}

function stub(): never {
	throw new Error("Not yet implemented.");
}

export { stub as compileFunction, stub as createContext, stub as createScript, stub as isContext, stub as measureMemory, stub as runInContext };

export default {
	"Script": Script,
	"compileFunction": stub,
	"createContext": stub,
	"createScript": stub,
	"isContext": stub,
	"measureMemory": stub,
	"runInContext": stub,
	"runInNewContext": runInNewContext,
	"runInThisContext": runInThisContext
};

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const vm = await import("node:vm");

		// What code a new context runs sees the context's names, and answers as Node's does.
		const cases = [
			[
				"a + b",
				{ "a": 1, "b": 2 }
			],
			["typeof a", {}],
			[
				"String(x).repeat(2)",
				{ "x": 3 }
			]
		] as const;

		for (const [code, context] of cases) {
			assert.deepEqual(runInNewContext(code, context), vm.runInNewContext(code, { ...context }));
			assert.deepEqual(new Script(code).runInNewContext(context), new vm.Script(code).runInNewContext({ ...context }));
		}

		assert.equal(runInThisContext("typeof globalThis"), "object");
	})();
}
