import type { Jobs, Listed } from "@brianjenkins94/util/jobs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isEntry } from "@brianjenkins94/util/env";
import { sleep } from "@brianjenkins94/util/sleep";
import { z } from "zod";
import { configureServerSays, defineTool, fail, ok, registerTool } from "./tool";

const LOOKED_EVERY_MS = 500;

// A server's jobs, for its agent (F-39): what's going and what asks, and the answer to one that does. The agent hears of
// a question once, after the answer of whichever tool it calls next. The jobs are the process's, whichever of its servers
// an agent is on.
export function serveJobs(server: McpServer, jobs: Pick<Jobs, "answer" | "list">): void {
	const told = new Set<string>();

	function tell(listed: Listed[]): Listed["asks"][] {
		const untold = listed.flatMap(({ asks }) => (asks === undefined || told.has(asks.id)
			? []
			: [asks]));

		for (const { id } of untold) {
			told.add(id);
		}

		return untold;
	}

	configureServerSays(server, async function() {
		const untold = tell(await jobs.list());

		return untold.length === 0
			? undefined
			: `Waiting for your answer, once you're done with what you're on (jobs_answer): ${JSON.stringify(untold)}`;
	});
	registerTool(server, defineTool({
		"name": "jobs_list",
		"config": {
			"title": "List jobs",
			"description": "The server's own work, oldest first: { jobs: [{ id, job, input, state, since, asks? }] }. One that's going is running now, one that's waiting is in line for its turn, and one that's asking waits for your answer, however long that takes: asks is its question, { id, text, choices? }, answered with jobs_answer.",
			"inputSchema": {
				"waitMs": z.number().int().min(0).max(600_000).optional().describe("Wait up to this long for one to ask, if none does (default 0).")
			}
		},
		"handler": async ({ waitMs = 0 }: { "waitMs"?: number }, { signal }) => {
			const until = Date.now() + waitMs;
			let listed = await jobs.list();

			while (!listed.some(({ asks }) => asks !== undefined) && Date.now() < until && !signal.aborted) {
				await sleep(LOOKED_EVERY_MS);
				listed = await jobs.list();
			}

			tell(listed);

			return ok({ "jobs": listed });
		}
	}));
	registerTool(server, defineTool({
		"name": "jobs_answer",
		"config": {
			"title": "Answer a job",
			"description": "Answer what a job asks (its asks, from jobs_list), and it goes on with your answer. Look into it first, and say why: if you can't tell, leave it asking. Returns { answered }.",
			"inputSchema": {
				"question": z.string().describe("The question's id."),
				"answer": z.string().describe("Your answer: one of its choices, if it gives any."),
				"why": z.string().optional().describe("Why, in a sentence, for the person who reads it.")
			}
		},
		"handler": async ({ question, answer, why }) => {
			const asks = (await jobs.list()).find((each) => each.asks?.id === question)?.asks;

			if (asks?.choices !== undefined && !asks.choices.includes(answer)) {
				return fail(`It takes one of ${asks.choices.join(", ")}.`);
			}

			return await jobs.answer(question, { "answer": answer, "why": why })
				? ok({ "answered": question })
				: fail(`Nothing asks ${question}: it was answered, or its job is over.`);
		}
	}));
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
	const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
	const { "McpServer": Server } = await import("@modelcontextprotocol/sdk/server/mcp.js");
	const asks = {
		"id": "1/needed",
		"text": "Is it needed?",
		"choices": ["yes", "no"]
	};
	const answers: unknown[] = [];
	let asking = true;
	const server = new Server({ "name": "test", "version": "0.0.0" });
	const client = new Client({ "name": "test", "version": "0.0.0" });
	const [near, far] = InMemoryTransport.createLinkedPair();

	serveJobs(server, {
		"list": async () => Promise.resolve(asking
			? [
					{
						"id": "1",
						"job": "look",
						"input": null,
						"state": "asking",
						"since": 0,
						"asks": asks
					}
				]
			: []),
		"answer": async function(question, answer) {
			answers.push([question, answer]);
			asking = false;

			return Promise.resolve(true);
		}
	});
	registerTool(server, defineTool({
		"name": "other",
		"config": { "description": "Another tool.", "inputSchema": {} },
		"handler": async () => ok("done")
	}));
	await server.connect(near);
	await client.connect(far);

	const call = async (name: string, args = {}) => {
		const { content, isError } = await client.callTool({ "name": name, "arguments": args });

		return {
			"texts": (content as { "text": string }[]).map(({ text }) => text),
			"failed": isError === true
		};
	};

	// an agent that isn't listening hears of a question after its next tool's answer, once
	const [answer, said] = (await call("other")).texts;

	assert.equal(answer, "\"done\"");
	assert.match(said, /Is it needed\?/u);
	assert.equal((await call("other")).texts.length, 1);

	// it finds it among the jobs, and only one of its choices answers it
	assert.deepEqual(JSON.parse((await call("jobs_list")).texts[0]).jobs[0].asks, asks);
	assert.equal((await call("jobs_answer", { "question": asks.id, "answer": "maybe" })).failed, true);
	await call("jobs_answer", { "question": asks.id, "answer": "no", "why": "nothing calls it" });
	assert.deepEqual(answers, [
		[
			asks.id,
			{ "answer": "no", "why": "nothing calls it" }
		]
	]);
	await client.close();
}
