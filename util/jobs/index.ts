import type { Logger } from "@brianjenkins94/util/logger";
import type { PersistedValue, StorageAdapter } from "reflow-ts";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { createEngine, createWorkflow } from "reflow-ts";
import { MemoryStorage } from "reflow-ts/test";

// What a job is given, and what a step of it answers: whatever JSON holds, and dates.
export type Value = PersistedValue;

// eslint-disable-next-line ts/consistent-type-definitions -- An interface isn't assignable to a Value, as it could gain keys.
export type Question = { "text": string; "choices"?: string[] };

// eslint-disable-next-line ts/consistent-type-definitions -- As above.
export type Answer = { "answer": string; "why"?: string };

export interface Step {
	// (what `asked` was answered before is answered so again, by any job, without running it)
	"run": <T extends Value>(name: string, asked: Value | undefined, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
	// (the job waits, taking up no room, until someone answers, however long that is)
	"ask": (name: string, question: Question) => Promise<Answer>;
}

// It runs again from its top when it goes on after a wait or a restart, and each step it already did answers as it did
// then: what it does between them has to come out the same.
// eslint-disable-next-line ts/no-explicit-any -- A job's input is its own, and `unknown` would refuse every job that names it.
export type Job = (input: any, step: Step) => Promise<void>;

export interface Listed {
	"id": string;
	"job": string;
	"input": Value;
	"state": "asking" | "going" | "waiting";
	"since": number;
	// (what it asks, under the id it's answered by)
	"asks"?: Question & { "id": string };
}

export interface Started { "id": Promise<string>; "done": Promise<boolean>; "stop": () => Promise<boolean> }

export interface Jobs<T extends Record<string, Job> = Record<string, Job>> {
	// (`done` says whether it got to its end, or was stopped or closed before; one started again under the same `key` is the one there is)
	"start": <K extends string & keyof T>(job: K, input: Parameters<T[K]>[0], key?: string) => Started;
	"list": () => Promise<Listed[]>;
	// (whether the question was still there to answer)
	"answer": (question: string, answer: Answer) => Promise<boolean>;
	"stop": (id: string) => Promise<boolean>;
	"close": () => Promise<void>;
}

const KEPT_FOR = "30d";

// (long enough for what waits on it to hear)
const DONE_FOR = "1m";

const ANSWER = "answer";

const STATES = {
	"running": "going",
	"pending": "waiting",
	"waiting": "asking"
} as const;

// (a job's input and an answer are taken as they come)
function taken() {
	return {
		"~standard": {
			"version": 1 as const,
			"vendor": "util",
			"validate": (value: unknown) => ({ "value": value as Value })
		}
	};
}

const askedAs = (name: string): string => `${name}: asked`;

// Jobs of named steps, `atOnce` at a time, in the order they're started. They're kept in memory, so they end with the
// process, unless whoever has them gives a storage of reflow-ts's that outlives it, theirs to close. reflow-ts runs them,
// and nothing else here knows it.
export function createJobs<const T extends Record<string, Job>>(jobs: T, { storage = new MemoryStorage(), atOnce = 1 }: { "storage"?: StorageAdapter; "atOnce"?: number } = {}, parent: Logger = log): Jobs<T> {
	const engine = createEngine({
		"storage": storage,
		"concurrency": atOnce,
		"workflows": Object.entries(jobs).map(([name, job]) => createWorkflow({
			"name": name,
			"input": taken(),
			"events": {
				[ANSWER]: taken()
			}
		}, async function({ input, step }) {
			await job(input, {
				"run": async (named, asked, run) => step.run(named, {
					...asked === undefined
						? {}
						: {
								"cache": {
									"ttl": KEPT_FOR,
									"key": () => asked
								}
							},
					"handler": async ({ signal }): Promise<Value> => run(signal)
				}) as ReturnType<typeof run>,
				"ask": async function(named, question) {
					await step.run(askedAs(named), async () => Promise.resolve(question));

					return await step.waitForEvent(named, { "event": ANSWER }) as Answer;
				}
			});
		})),
		"hooks": {
			"onRunFailed": ({ workflow, stepName, error }) => {
				parent.error("a job failed", { "job": workflow, "step": stepName, "error": error.message });
			},
			"onError": (error) => {
				parent.error("the jobs' runner failed", { "error": error.message });
			}
		}
	});
	const ready = engine.start();
	const closed = new AbortController();
	const answered = new Set<string>();

	async function stop(id: string): Promise<boolean> {
		await ready;

		return engine.cancel(id);
	}

	async function list(): Promise<Listed[]> {
		await ready;

		const runs = await Promise.all(Object.keys(jobs).flatMap((job) => Object.keys(STATES).map(async (status) => engine.listRuns({ "workflow": job, "status": status as keyof typeof STATES }))));
		const listed = await Promise.all(runs.flat().map(async function(run): Promise<Listed> {
			const steps = run.status === "waiting"
				? (await engine.getRunStatus(run.id))?.steps ?? []
				: [];
			const asking = steps.find((each) => each.status === "waiting" && !answered.has(`${run.id}/${each.name}`));
			const question = steps.find((each) => each.name === askedAs(asking?.name))?.output as Question | undefined;

			return {
				"id": run.id,
				"job": run.workflow,
				"input": run.input,
				"state": run.status === "waiting" && question === undefined
					? "waiting"
					: STATES[run.status as keyof typeof STATES],
				"since": run.createdAt,
				...question !== undefined && {
					"asks": { "id": `${run.id}/${asking.name}`, ...question }
				}
			};
		}));

		return listed.sort((one, other) => one.since - other.since);
	}

	return {
		"start": function(job, input, key) {
			const id = ready.then(async () => (await engine.enqueue(job, input as never, key === undefined
				? undefined
				: { "idempotencyKey": key })).id);
			const done = (async function() {
				const run = await engine.waitForRun(await id, { "signal": closed.signal }).catch(function(error: unknown) {
					if (closed.signal.aborted) {
						return undefined;
					}

					throw error;
				});

				if (run === undefined) {
					return false;
				}

				const { status, error } = run;

				await engine.prune({ "olderThan": DONE_FOR });

				if (status === "failed") {
					throw new Error(error?.message ?? "The job failed.");
				}

				return status === "completed";
			})();

			// (its failure is logged, so one nobody waits for doesn't end the process)
			done.catch(() => undefined);

			return {
				"id": id,
				"done": done,
				"stop": async () => stop(await id)
			};
		},
		"list": list,
		"answer": async function(question, answer) {
			// (one answered twice would answer the job's next question too)
			if (!(await list()).some(({ asks }) => asks?.id === question) || answered.has(question)) {
				return false;
			}

			answered.add(question);

			return engine.sendEvent(question.slice(0, question.indexOf("/")), ANSWER, answer);
		},
		"stop": stop,
		"close": async function() {
			await ready;
			await engine.stop();
			closed.abort();
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { until } = await import("@brianjenkins94/util/until");
	const ran: string[] = [];
	const heard: Answer[] = [];
	const jobs = createJobs({
		"look": async function({ file }: { "file": string }, step) {
			const found = await step.run("find", file, async () => {
				ran.push(file);

				return Promise.resolve(`${file}:3`);
			});

			heard.push(await step.ask("first", {
				"text": `Is ${found} needed?`,
				"choices": ["yes", "no"]
			}));
			heard.push(await step.ask("second", { "text": "Why?" }));
		},
		"quick": async function(_input: null, step) {
			await step.run("nothing", undefined, async () => Promise.resolve(null));
		},
		"slow": async function(_input: null, step) {
			await step.run("wait", undefined, async (signal) => new Promise<null>((_resolve, reject) => {
				signal.addEventListener("abort", () => {
					reject(new Error("stopped"));
				});
			}));
		}
	});
	const asking = async (text: string) => until(text, async () => (await jobs.list()).find(({ asks }) => asks?.text === text), { "intervalMs": 10 });

	// a job that asks waits, others go on meanwhile, and it goes on with what it's told, its earlier steps not run again
	const look = jobs.start("look", { "file": "a.ts" });
	const { asks, state } = await asking("Is a.ts:3 needed?");

	assert.equal(state, "asking");
	assert.deepEqual(asks.choices, ["yes", "no"]);
	assert.equal(await jobs.start("quick", null).done, true);

	// answered twice at once, only one is taken, and the job's next question still waits
	const both = await Promise.all([
		jobs.answer(asks.id, { "answer": "no" }),
		jobs.answer(asks.id, { "answer": "yes" })
	]);

	assert.equal(both.filter(Boolean).length, 1);
	await jobs.answer((await asking("Why?")).asks.id, { "answer": "because" });
	assert.equal(await look.done, true);
	assert.equal(heard.at(-1).answer, "because");
	assert.deepEqual(ran, ["a.ts"]);

	// what a step was asked before is answered so again, by another job
	const again = jobs.start("look", { "file": "a.ts" });

	await asking("Is a.ts:3 needed?");
	assert.deepEqual(ran, ["a.ts"]);

	// one that's stopped, waiting or going, is over, and one after it goes
	assert.equal(await again.stop(), true);
	assert.equal(await again.done, false);

	const slow = jobs.start("slow", null);

	await until("it's going", async () => (await jobs.list()).some((each) => each.state === "going"), { "intervalMs": 10 });
	await slow.stop();
	assert.equal(await jobs.start("quick", null).done, true);
	assert.deepEqual(await jobs.list(), []);
	await jobs.close();

	// jobs given the storage others were kept in go on from where those were, a question still waiting
	const storage = new MemoryStorage();
	const did: string[] = [];
	const kept = () => createJobs({
		"judge": async function(_input: null, step) {
			await step.run("find", undefined, async () => Promise.resolve(did.push("find")));

			const { answer } = await step.ask("needed", { "text": "Is it needed?" });

			await step.run("tell", undefined, async () => Promise.resolve(did.push(answer)));
		}
	}, { "storage": storage });
	const asked = async (from: ReturnType<typeof kept>) => until("it asks", async () => (await from.list()).find((each) => each.asks !== undefined), { "intervalMs": 10 });
	const before = kept();

	// (started twice under one key, it's one job)
	const waited = before.start("judge", null, "once");

	assert.equal(await before.start("judge", null, "once").id, (await asked(before)).id);
	await before.close();
	// (nothing goes on waiting for it here, which would keep the process)
	assert.equal(await waited.done, false);

	const after = kept();

	await after.answer((await asked(after)).asks.id, { "answer": "no" });
	await until("it's over", async () => (await after.list()).length === 0, { "intervalMs": 10 });
	assert.deepEqual(did, ["find", "no"]);
	await after.close();
}
