import type { ToolResult } from "./tool";
import { isEntry } from "@brianjenkins94/util/env";

// Finished answers nobody has asked for yet, past which the oldest goes.
const KEPT = 20;

interface Call {
	"tool": string;
	"startedAt": number;
	"answer": Promise<ToolResult>;
	"said": () => string | undefined;
	"stop": () => void;
	"done": boolean;
}

export interface Calls {
	/** `answer`, or past `yieldMs` how it's going so far, the call left running under a name. */
	"yielding": (call: Omit<Call, "done" | "startedAt">, yieldMs: number) => Promise<ToolResult>;
	/** A call that yielded: its answer if it comes within `waitMs`, else how it's going by then. */
	"wait": (id: string, waitMs: number, stop?: boolean) => Promise<ToolResult>;
	"stopAll": () => void;
}

function text(value: unknown, isError = false): ToolResult {
	return {
		"content": [
			{
				"type": "text",
				"text": typeof value === "string"
					? value
					: JSON.stringify(value, null, 2)
			}
		],
		...isError && { "isError": true }
	};
}

export function createCalls(): Calls {
	const calls = new Map<string, Call>();
	let count = 0;

	async function answerWithin(id: string, waitMs: number): Promise<ToolResult> {
		const call = calls.get(id);
		let timer: ReturnType<typeof setTimeout>;
		const answer = await Promise.race([
			call.answer,
			new Promise<undefined>((resolve) => { timer = setTimeout(resolve, waitMs, undefined); })
		]).finally(() => { clearTimeout(timer); });

		if (answer !== undefined) {
			calls.delete(id);

			return answer;
		}

		return text({
			"running": id,
			"tool": call.tool,
			"seconds": Math.round((Date.now() - call.startedAt) / 1000),
			...call.said() !== undefined && {
				"soFar": call.said()
			},
			"next": "It's still going. Tell the person how it's going, then call calls_wait with this as its call for more or for its answer; with stop, to stop it."
		});
	}

	return {
		"yielding": async (call, yieldMs) => {
			count += 1;

			const id = `${call.tool}-${String(count)}`;
			const kept: Call = {
				...call,
				"startedAt": Date.now(),
				"done": false
			};

			calls.set(id, kept);
			// eslint-disable-next-line no-void -- The answer is waited for below, and this only notes that it came.
			void call.answer.then(() => {
				kept.done = true;

				const unasked = [...calls].filter(([, { done }]) => done);

				for (const [old] of unasked.slice(0, Math.max(0, unasked.length - KEPT))) {
					calls.delete(old);
				}
			});

			return answerWithin(id, yieldMs);
		},
		"wait": async (id, waitMs, stop = false) => {
			const call = calls.get(id);

			if (call === undefined) {
				const running = [
					...calls.keys()
				];

				return text(`No call is named ${id}: its answer was given already, or it never was. ${running.length === 0
					? "None is running."
					: `There's ${running.join(", ")}.`}`, true);
			}

			if (stop) {
				call.stop();
			}

			return answerWithin(id, waitMs);
		},
		"stopAll": () => {
			for (const call of calls.values()) {
				call.stop();
			}

			calls.clear();
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const read = (result: ToolResult) => JSON.parse((result.content[0] as { "text": string }).text);
	const started = (calls: Calls, tool: string, said?: string) => {
		const { promise, resolve } = Promise.withResolvers<ToolResult>();

		return {
			"finish": resolve,
			"first": calls.yielding({
				"tool": tool,
				"answer": promise,
				"said": () => said,
				"stop": () => { resolve(text("stopped", true)); }
			}, 20)
		};
	};

	// a quick call answers as if nothing were there to wait for it
	{
		const quick = started(createCalls(), "quick");

		quick.finish(text("done"));
		assert.deepEqual(await quick.first, text("done"));
	}

	// a slow one says how it's going, goes on, and gives its answer once
	{
		const calls = createCalls();
		const slow = started(calls, "slow", "3 of 8");
		const { running, soFar } = read(await slow.first);

		assert.equal(soFar, "3 of 8");
		assert.equal(read(await calls.wait(running, 20)).running, running);

		slow.finish(text("done"));
		assert.deepEqual(await calls.wait(running, 1000), text("done"));
		assert.equal((await calls.wait(running, 20)).isError, true);
	}

	// one that's stopped answers as the tool does when it's stopped
	{
		const calls = createCalls();
		const { running } = read(await started(calls, "slow").first);

		assert.deepEqual(await calls.wait(running, 1000, true), text("stopped", true));
	}
}
