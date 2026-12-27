/**
 * The MCP tool MODEL — the one definition of what a tool is and how it registers onto an McpServer,
 * shared by every construction path: `serveMcp`/`runStdio` (dedicated stdio), `runBridge`/`mountMcp`
 * (the streaming `/mcp` transport), and `util/router`'s colocation binder. So a tool authored once
 * (`export default defineTool(...)`) registers identically — same `ToolContext`, same MRTR confirmation
 * — whether it's served from a dedicated MCP server or colocated beside HTTP routes.
 *
 * This leaf depends only on the MCP SDK + zod (no router, no transports), so `util/router` can lazy-import
 * it and stay SDK-free for HTTP-only consumers, and `util/mcp` can build on it without a cycle.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { shortHash } from "@brianjenkins94/util/hash";
import { z } from "zod";
// The broker scope leaf (zero-dep ALS) — the Vite plugin's rewritten node:fs/child_process shim reads the same
// store to gate fs/exec, and the fetch wrap reads it for net; the gate logic (closures) is built below. Loaded only
// when a server brokers a handler, so importing this module for its definitions (as a page does) never loads
// node:async_hooks.
import type { BrokerScope } from "./broker";
import { sinks } from "@brianjenkins94/util/logger";
// The run ledger and the policy (util/silo) — parser-free (util/fs only), so recording/gating never pulls the analysis.
import type { Confidence, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { SiloPaths } from "@brianjenkins94/util/silo/paths";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import { confidence } from "@brianjenkins94/util/silo/evidence";
import { policyPath, userPolicyPath } from "@brianjenkins94/util/silo/layout";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { parsePolicy, ruleFor, withRule } from "@brianjenkins94/util/silo/policy";
import { allRuns, gitUser, keepRun, nodeEnvironment, packRuns } from "@brianjenkins94/util/silo/runs";
// The broker's shared decision core (BERNARD redline + JUDICIAL) — reused for runtime net + fs gating.
import type { Calls } from "./calls";
import { judicial, redline } from "@brianjenkins94/util/silo/enforce/decide.mjs";
import { createCalls } from "./calls";

export interface ToolResult { "content": { "type": "text"; "text": string }[]; "isError"?: boolean }

// LogRecord level → MCP logging level; anything below `info` stays local-only (still hits the default sinks).
const TO_MCP_LEVEL: Record<string, string> = {
	"trace": "debug",
	"debug": "debug",
	"info": "info",
	"warn": "warning",
	"error": "error",
	"fatal": "critical"
};
const CLIENT_LEVELS = new Set(["info", "warn", "error", "fatal"]);

/**
 * Forward this server's logger records to the MCP client as `notifications/message` (needs the `logging`
 * capability). info+ only, so the client isn't drowned in debug/trace. Self-detaches on server close, so a
 * per-session bridge server neither leaks a sink nor logs to a dead session. Returns a manual detach too.
 */
export function attachLogging(server: McpServer): () => void {
	let sending = false;

	const sink = (record: { "level": string; "span"?: string }): void => {
		if (sending || !CLIENT_LEVELS.has(record.level)) {
			return;
		}

		sending = true; // guard: sendLoggingMessage must never re-enter dispatch and loop

		try {
			Promise.resolve(server.server.sendLoggingMessage({ "level": TO_MCP_LEVEL[record.level] ?? "info", "logger": record.span, "data": record })).catch(() => undefined);
		} catch {}

		sending = false;
	};

	sinks.push(sink);

	const detach = (): void => {
		const index = sinks.indexOf(sink);

		if (index !== -1) {
			sinks.splice(index, 1);
		}
	};

	const previous = server.server.onclose;

	server.server.onclose = (): void => {
		detach();
		previous?.();
	};

	return detach;
}

/**
 * Passed to every tool handler as its 2nd arg. Generic MCP capabilities that aren't specific to any
 * one server — today just elicitation (asking the human mid-call). Tools that don't need it ignore it.
 */
export interface ToolContext {
	/** Aborts when the in-flight tool call is cancelled by the client. */
	"signal": AbortSignal;
	/**
	 * Ask the human for input mid-call (MCP elicitation). Returns the raw result — `action` is
	 * "accept" | "decline" | "cancel", with `content` on accept. Needs an elicitation-capable client
	 * (Claude Code is) and, under the dev bridge, the streaming transport (see bridge.ts).
	 */
	"elicit": (params: { "message": string; "requestedSchema"?: Record<string, unknown> }) => Promise<ElicitResult>;
	/**
	 * Yes/no gate (MRTR): resolves true only if this prompt was already approved, otherwise throws to
	 * surface a re-invoke-with-approval result. Approval keys on `key` (default: `message`), so a prompt
	 * whose text varies between calls — interpolated counts, timestamps, ids — MUST pass a stable `key`
	 * (a fixed string naming the action), or it never matches on re-invoke and loops.
	 */
	"confirm": (message: string, key?: string) => Promise<boolean>;
	/**
	 * Register a new tool on the LIVE server and notify the client (tools/list_changed), so it becomes
	 * usable without a restart. Throws if the name is already registered.
	 */
	"addTool": (tool: McpTool) => void;
	/**
	 * Upsert a tool on the LIVE server (tools/list_changed): if the name is already registered, replace its
	 * definition — title, description, input schema, handler — in place; otherwise add it. Use when a
	 * re-derived tool should REPLACE the running one live (e.g. it's now paginated), with no restart.
	 */
	"updateTool": (tool: McpTool) => void;
	/**
	 * Report progress for a long-running op. Only reaches the client if it opted in by sending a
	 * progressToken with the call (else a no-op); `total` is optional (indeterminate progress). What's `said` last is
	 * also what a call that yields (`yieldMs`) answers with so far.
	 */
	"progress": (progress: number, total?: number, said?: string) => void;
	/**
	 * This tool's trust confidence from the server's run ledger (`.silo/runs/`) — a score that rises with clean
	 * runs and fades when the tool changes. `undefined` if the server keeps no ledger
	 * (a colocated bind() that never went through serveMcp/runBridge).
	 */
	"confidence": () => Confidence | undefined;
}

export interface McpTool {
	"name": string;
	// `yieldMs`: a call that takes longer answers with how it's going and goes on, and calls_wait gives the rest.
	"config": { "title"?: string; "description": string; "inputSchema": Record<string, unknown>; "yieldMs"?: number };
	// eslint-disable-next-line ts/no-explicit-any -- A tool's args are shaped by its own input schema, and `unknown` would refuse every handler that names them.
	"handler": (args: any, context: ToolContext) => ToolResult | Promise<ToolResult>;
}

/** Identity helper that gives a tool file its type + `export default defineTool({...})` shape. */
export function defineTool(tool: McpTool): McpTool {
	return tool;
}

/** Wrap a value (or a promise of one) as a successful JSON tool result. */
export async function ok(value: unknown): Promise<ToolResult> {
	return {
		"content": [
			{
				"type": "text",
				"text": JSON.stringify(await value, undefined, 2)
			}
		]
	};
}

export function fail(message: string): ToolResult {
	return {
		"content": [
			{ "type": "text", "text": message }
		],
		"isError": true
	};
}

/** A tool file default-exports one tool or an array of them (admin's uniform GETs are a table). */
export function toolsFromDefault(value: McpTool | McpTool[] | undefined): McpTool[] {
	if (Array.isArray(value)) {
		return value;
	}

	return value
		? [value]
		: [];
}

/** True if a value looks like an McpTool (a callable handler + a config) — used to tell a tool's default
 *  export from an HTTP-only file's default when the router dispatches colocated files by shape. */
export function isMcpTool(value: unknown): value is McpTool {
	return typeof value === "object" && value !== null && typeof (value as McpTool).handler === "function" && typeof (value as McpTool).config === "object";
}

/** Default elicitation schema — an empty accept/decline (used by `elicit` when a caller passes no schema). */
const CONFIRM_SCHEMA = { "type": "object", "properties": {}, "required": [] };

/** Thrown by `context.confirm` when the user hasn't approved a prompt yet — caught into an MRTR result below. */
class ConfirmationRequired extends Error {
	public readonly prompt: string;
	/** Stable approval token (defaults to `prompt`) — what goes into `_approved`, so a dynamic prompt can stay matchable. */
	public readonly key: string;
	public readonly approved: string[];

	public constructor(prompt: string, key: string, approved: string[]) {
		super(prompt);
		this.name = "ConfirmationRequired";
		this.prompt = prompt;
		this.key = key;
		this.approved = approved;
	}
}

/**
 * MRTR confirmation. A tool asked to confirm something it hasn't been approved for. Client elicitation
 * auto-declines under agent-driven calls, so instead of prompting we hand the AGENT a result it can act on:
 * surface the prompt to the user, then RE-INVOKE with the prompt added to `_approved`. Each distinct prompt
 * is approved individually, so one "yes" can't rubber-stamp a later, unseen action (e.g. a write gated
 * behind a Chrome-restart). Stateless: the re-invocation carries the approvals, the server holds nothing.
 */
function confirmationResult(error: ConfirmationRequired): ToolResult {
	return {
		"content": [
			{
				"type": "text",
				"text": `⚠️ CONFIRMATION REQUIRED — nothing was executed.\n\n${error.prompt}\n\n`
					+ "Show this to the user verbatim. If — and only if — they approve, re-invoke this tool with the "
					+ `IDENTICAL arguments plus:\n  "_approved": ${JSON.stringify([...error.approved, error.key])}\n`
					+ "If they decline, do not re-invoke."
			}
		]
	};
}

// ── Run ledger: every tool invocation is a run in the server's run ledger (util/silo/evidence's envelopes — the one
//    ledger, the editor's too), so a server accrues a trust score per tool with no per-tool wiring. A tool's run names
//    it as its entry (`tool:<name>`) and its content hash as that entry's version. Each says it's
//    `local` by default, so no commit shares it: a server's tools are called far more often than anyone would want in a
//    shared history, and a tool's confidence is then this machine's. `configureServerRuns(…, { "share": true })` leaves
//    them for a commit to share, beside collaborators'. The server's `.silo/` root is set by
//    serveMcp/runStdio and runBridge; without it, recording is a silent no-op (e.g. a colocated bind() that never went
//    through serveMcp). ──
const serverPaths = new WeakMap<McpServer, SiloPaths>();
const serverRuns = new WeakMap<McpServer, { "user": string; "share": boolean }>();
// (what the ledger held as the server first ran a tool, and its own runs since)
const serverLedgers = new WeakMap<McpServer, Promise<RunEnvelope[]>>();

/** Point a server's run ledger at `root`'s `.silo/` — its runs kept local unless `share` (see above). Called by the
 *  serve paths. */
export function configureServerRuns(server: McpServer, root: string, options: { "share"?: boolean } = {}): void {
	serverPaths.set(server, siloPaths(root));
	serverRuns.set(server, {
		"user": gitUser(root) ?? "local",
		"share": options.share === true
	});
}

/** A tool's content hash — config + handler source — so its confidence decays when the tool definition changes. */
async function shaOfTool(tool: McpTool): Promise<string> {
	return shortHash(JSON.stringify(tool.config ?? {}) + String(tool.handler));
}

/** A tool, as a run's entry. */
const toolEntry = (name: string): string => "tool:" + name;

/** Confidence for a tool (by its content hash) from the server's ledger (undefined when the server keeps no `.silo/`). */
async function ledgerOf(server: McpServer): Promise<RunEnvelope[] | undefined> {
	const paths = serverPaths.get(server);

	if (paths !== undefined && !serverLedgers.has(server)) {
		serverLedgers.set(server, allRuns(paths, ["saw"]).catch(() => []));
	}

	return serverLedgers.get(server);
}

/** Keep a run in the ledger — best-effort, so a ledger write never affects the tool's result. */
async function recordToolRun(server: McpServer, name: string, sha: string, startedAt: string, exit: number): Promise<void> {
	const paths = serverPaths.get(server);

	const runs = serverRuns.get(server);

	if (paths === undefined || runs === undefined) {
		return;
	}

	const run: RunEnvelope = {
		"type": "run",
		"id": crypto.randomUUID(),
		"title": name,
		"entry": toolEntry(name),
		"cwd": "",
		"startedAt": startedAt,
		"endedAt": new Date().toISOString(),
		"exit": exit,
		...runs.share
			? {}
			: { "local": true },
		"user": runs.user,
		"environment": nodeEnvironment(),
		"files": { [toolEntry(name)]: sha }
	};

	(await ledgerOf(server)).push(run);
	await keepRun(paths, run).then(async () => packRuns(paths, runs.user)).catch(() => undefined);
}

// ── Runtime capability broker. During a brokered tool handler, node-side `fetch` (net) and every `util/fs`
//    read/write (fs) are gated with the FINE scope (`net:<host>`, `fs:read:/path`) via the broker's decision
//    core (BERNARD redline + JUDICIAL), the policy (a grant is a rule in the person's policy, about the tool), and
//    the MRTR confirm.
//    Enforcement is ALS-scoped (util/mcp/broker): a call made OUTSIDE a brokered handler — or by the server's own
//    infrastructure under its tree — passes straight through. fs is intercepted at the util/fs chokepoint (the
//    lint rule forbids direct node:fs), so no boxed `--import` launch is needed.
const brokeredServers = new WeakSet<McpServer>();
let brokerInstalled = false;

/** Turn on runtime capability gating for a server's tools (called by the serve paths unless disabled). */
export function configureServerBroker(server: McpServer): void {
	brokeredServers.add(server);

	if (!brokerInstalled) {
		installBroker();
		brokerInstalled = true;
	}
}

/**
 * Build the net + fs gate closures for ONE invocation of a tool — captures that invocation's `_approved` set,
 * so an MRTR re-invocation carries the grant. Both gates share one decision path: an in-tree fs path passes; a
 * BERNARD redline scope needs an explicit break-glass approval (never persisted); the policy — the person's
 * `.silo/policy/<user>.json` over the shared contract, a rule about this tool's calls (`program is tool:<name>`) or
 * any — allows or denies; JUDICIAL denies (throw) or allows; otherwise the human MRTR-confirms, and a confirmed scope
 * is an "Allow always": a rule about this tool in their policy. `requireApproval` throws ConfirmationRequired
 * synchronously, so it works for the sync fs gate too.
 */
function makeGates(name: string, paths: SiloPaths | undefined, approved: string[]): Pick<BrokerScope, "gateFs" | "gateNet"> {
	const requireApproval = (message: string, key: string): void => {
		if (!approved.includes(key)) {
			throw new ConfirmationRequired(message, key, approved);
		}
	};

	// What a fine scope (`net:<host>`, `fs:read:/path`, `exec:<command>`) is, as a rule names it, and the tool making it.
	const callOf = (capScope: string): { "capability": string; "resource": string } => {
		const [kind = "", ...rest] = capScope.split(":");

		return kind === "fs"
			? {
					"capability": `fs:${rest[0] ?? "read"}`,
					"resource": rest.slice(1).join(":")
				}
			: {
					"capability": kind,
					"resource": rest.join(":")
				};
	};

	const about = { "program": `tool:${name}` };
	const user = (): string => (paths === undefined
		? "local"
		: gitUser(paths.root) ?? "local");
	const read = (file: string): Policy => parsePolicy(fs.existsSync(file)
		? fs.readFileSync(file)
		: "");
	// The person's rules first, then the contract's: the first deciding one decides.
	const policyDecides = (capScope: string): string | undefined => {
		if (paths === undefined) {
			return undefined;
		}

		const { capability, resource } = callOf(capScope);
		const rules = [
			userPolicyPath(user()),
			policyPath()
		].flatMap((layout) => read(path.join(paths.root, layout)).rules);

		return ruleFor({ "version": 1, "rules": rules }, { ...about, "capability": capability, "resource": resource }, ["allow", "deny", "skip"])?.then.find((step) => ["allow", "deny", "skip"].includes(step.action_id))?.action_id;
	};

	const persist = (capScope: string): void => {
		if (paths === undefined) {
			return;
		}

		try {
			const { capability, resource } = callOf(capScope);
			const file = path.join(paths.root, userPolicyPath(user()));

			fs.mkdirSync(path.dirname(file), { "recursive": true });
			fs.writeFileSync(file, JSON.stringify(withRule(read(file), capability, resource, "allow", new Date().toISOString(), about), null, "\t") + "\n");
		} catch {}
	};

	const decide = (capScope: string, message: string, request: object): void => {
		// (the redline first: nothing granted outranks it)
		if (redline(capScope)) {
			requireApproval(`⛔ BERNARD REDLINE — ${capScope}\n\nTool "${name}" is reaching a capability on the catastrophic list, which is never a routine grant. Approve ONLY as a deliberate, one-time break-glass.`, `bernard:${name}:${capScope}`);

			return;   // break-glass approved for THIS invocation; deliberately NOT persisted
		}

		const ruled = policyDecides(capScope);

		if (ruled === "allow") {
			return;
		}

		if (ruled === "deny" || ruled === "skip") {
			throw new Error(`[broker] DENIED ${capScope} — by the policy`);
		}

		const verdict = judicial(request);

		if (verdict?.behavior === "deny") {
			throw new Error(`[broker] DENIED ${capScope} — JUDICIAL: ${verdict.message ?? "deny"}`);
		}

		if (verdict?.behavior !== "allow") {
			requireApproval(message, `${name}:${capScope}`);
		}

		persist(capScope);
	};

	return {
		// eslint-disable-next-line ts/require-await -- BrokerScope's gateNet returns a Promise, and a refusal from decide becomes its rejection.
		"gateNet": async (host: string): Promise<void> => {
			decide(`net:${host}`, `Allow tool "${name}" to make a network request to net:${host}?`, {
				"kind": "net",
				"scope": `net:${host}`,
				"host": host,
				"tool": name
			});
		},
		"gateFs": (op: "read" | "write", target: string): void => {
			const abs = path.resolve(target);

			// In-tree: a path under the server's own root (its `.silo/`, logs, tools) is routine — the server's
			// own infrastructure runs inside the handler's ALS scope too, and must not be gated.
			if (paths !== undefined && (abs === paths.root || abs.startsWith(paths.root + path.sep))) {
				return;
			}

			decide(`fs:${op}:${abs}`, `Allow tool "${name}" to ${op} ${abs}?`, {
				"kind": "fs",
				"op": op,
				"scope": `fs:${op}:${abs}`,
				"path": abs,
				"tool": name
			});
		},
		"gateExec": (command: string): void => {
			decide(`exec:${command}`, `Allow tool "${name}" to run \`${command}\`?`, {
				"kind": "exec",
				"scope": `exec:${command}`,
				"command": command,
				"tool": name
			});
		}
	};
}

/** Install the process-wide `fetch` wrapper once. Enforces only when a brokered handler is on the stack (broker
 *  scope set with a gateNet); every other fetch — server infrastructure — is untouched. fs is gated in util/fs. */
function installBroker(): void {
	const realFetch = globalThis.fetch;

	if (typeof realFetch !== "function") {
		return;
	}

	// eslint-disable-next-line ts/no-explicit-any -- It takes whatever fetch is called with, and reads `.url` from a Request or anything like one.
	globalThis.fetch = async function(this: unknown, input: any, init?: any) {
		const gateNet = (await import("./broker.js")).brokerStore.getStore()?.gateNet;

		if (gateNet === undefined) {
			return realFetch.call(this, input, init);
		}

		let host = "*";

		try {
			host = new URL(typeof input === "string"
				? input
				: (input?.url ?? String(input))).host || "*";
		} catch {}

		await gateNet(host);

		return realFetch.call(this, input, init);
	};
}

/**
 * The SDK tool callback both transports share. `resolve` yields the tool to run — a fixed tool for stdio,
 * a freshly hot-reloaded one for the bridge. Confirmation is MRTR (see confirmationResult): `context.confirm`
 * throws when unapproved so tool code can stay `if (!await confirm(msg)) …`, and this catches it into a
 * re-invoke-with-approval result. `_approved` (added to every tool's inputSchema) carries the grants. Each
 * real invocation (success or failure — NOT an MRTR confirmation gate) is appended to the run ledger.
 */
export function makeToolCallback(server: McpServer, name: string, resolve: () => McpTool | undefined | Promise<McpTool | undefined>) {
	// eslint-disable-next-line ts/no-explicit-any -- The SDK types args by each tool's schema and extra by its request, and this one callback serves every tool.
	return async (args: any, extra: any): Promise<ToolResult> => {
		const approved: string[] = Array.isArray(args?._approved)
			? args._approved
			: [];
		const toolArgs = {
			...(args ?? {})
		};

		delete toolArgs._approved;

		let candidate: McpTool | undefined;

		try {
			candidate = await resolve();
		} catch (error) {
			return fail(`${name} failed to load: ${error instanceof Error
				? error.message
				: String(error)}`);
		}

		if (candidate === undefined) {
			return fail(`${name} is no longer registered`);
		}

		const resolved = candidate;   // narrowed — used by the handler call below
		// Its content hash, once for this call: what its confidence and its run in the ledger are keyed on.
		const sha = await shaOfTool(resolved);
		const startedAt = new Date().toISOString();
		const ledger = await ledgerOf(server);
		const { yieldMs } = resolved.config;
		// (the client's cancel stops a call it's still waiting on; one that yielded has answered it, and is stopped by calls_wait)
		const stopping = new AbortController();
		let said: string | undefined;

		const context: ToolContext = {
			"signal": yieldMs === undefined
				? extra.signal
				: AbortSignal.any([extra.signal, stopping.signal]),
			// Raw elicitation — still used by tools that request structured input (e.g. admin_review_discoveries).
			// NOTE: agent-driven calls auto-decline in some clients (incl. Claude Code); prefer `confirm` (MRTR).
			"elicit": (params) => server.server.elicitInput(
				// eslint-disable-next-line ts/no-explicit-any -- The SDK's requestedSchema type is narrower than the JSON Schema a tool passes.
				{ "message": params.message, "requestedSchema": (params.requestedSchema ?? CONFIRM_SCHEMA) as any },
				{ "relatedRequestId": extra.requestId }
			),
			// MRTR yes/no gate: true only if this prompt's key was already approved, else throw → re-invoke result.
			// key defaults to the message; a tool with a dynamic prompt passes a stable key so it stays matchable.
			// eslint-disable-next-line ts/require-await -- ToolContext's confirm returns a Promise, and a missing approval becomes its rejection.
			"confirm": async (message, key = message) => {
				if (approved.includes(key)) {
					return true;
				}

				throw new ConfirmationRequired(message, key, approved);
			},
			"addTool": (tool: McpTool) => { registerTool(server, tool); },
			"updateTool": (tool: McpTool) => { updateTool(server, tool); },
			"progress": (progress, total, saying) => {
				said = saying ?? said;

				const token = (extra)._meta?.progressToken;

				if (token === undefined) {
					return;
				}

				// eslint-disable-next-line no-void -- Progress is fire-and-forget: the tool goes on without waiting for the client to get it.
				void (extra).sendNotification?.({
					"method": "notifications/progress",
					"params": {
						"progressToken": token,
						"progress": progress,
						...(total !== undefined
							? { "total": total }
							: {}),
						...saying !== undefined && { "message": saying }
					}
				});
			},
			// This tool's trust confidence from the server's run ledger (churn-decayed; undefined if none kept).
			"confidence": () => (ledger === undefined
				? undefined
				: confidence(ledger, toolEntry(name), sha))
		};

		const answer = async (): Promise<ToolResult> => {
			try {
				const runHandler = () => resolved.handler(toolArgs, context);
			// A brokered server gates the handler's node-side net + fs calls inside a broker scope; others run bare.
				const result = brokeredServers.has(server)
					? await (await import("./broker.js")).brokerStore.run({
							"name": name,
							...makeGates(name, serverPaths.get(server), approved)
						}, runHandler)
					: await runHandler();

				// eslint-disable-next-line no-void -- The ledger is best-effort: the tool answers without waiting for it.
				void recordToolRun(server, name, sha, startedAt, result.isError ? 1 : 0);

				return result;
			} catch (error) {
				if (error instanceof ConfirmationRequired) {
					return confirmationResult(error);   // an MRTR gate — nothing executed, not a run
				}

				// eslint-disable-next-line no-void -- The ledger is best-effort: the tool answers without waiting for it.
				void recordToolRun(server, name, sha, startedAt, 1);

				return fail(`${name} failed: ${error instanceof Error
					? error.message
					: String(error)}`);
			}
		};

		return withSaid(server, yieldMs === undefined
			? answer()
			: callsOf(server).yielding({
					"tool": name,
					"answer": answer(),
					"said": () => said,
					"stop": () => { stopping.abort(new Error("The call was stopped.")); }
				}, yieldMs));
	};
}

const serverSays = new WeakMap<McpServer, () => Promise<string | undefined>>();

/** What a server has to say to its agent, asked at each answer and added after it: nothing else reaches an agent that
 *  isn't listening. */
export function configureServerSays(server: McpServer, says: () => Promise<string | undefined>): void {
	serverSays.set(server, says);
}

async function withSaid(server: McpServer, answer: Promise<ToolResult>): Promise<ToolResult> {
	const result = await answer;
	const said = await serverSays.get(server)?.().catch(() => undefined);

	return said === undefined
		? result
		: {
				...result,
				"content": [
					...result.content,
					{ "type": "text", "text": said }
				]
			};
}

const runningCalls = new WeakMap<McpServer, Calls>();

const WAIT_MS = 45_000;

// A server's calls that yielded, and the tool that waits for them: there from its first tool that may yield. They stop
// when the client goes, as a call it's waiting on does.
function callsOf(server: McpServer): Calls {
	const known = runningCalls.get(server);

	if (known !== undefined) {
		return known;
	}

	const calls = createCalls();

	runningCalls.set(server, calls);
	registerTool(server, defineTool({
		"name": "calls_wait",
		"config": {
			"title": "Wait for a call",
			"description": "A slow tool's call answers with { running, soFar } while it goes on: this waits for the rest. Give running as call: you get the tool's own answer if it comes in time, else how it's going by then, to be asked again. Tell the person how it's going between. An answer is given once.",
			"inputSchema": {
				"call": z.string().describe("The call's name, from its running."),
				"waitMs": z.number().int().min(0).max(600_000).optional().describe(`How long to wait (default ${String(WAIT_MS)}).`),
				"stop": z.boolean().optional().describe("Stop it, and give what it answers.")
			}
		},
		"handler": async ({ call, waitMs = WAIT_MS, stop }) => calls.wait(call, waitMs, stop)
	}));

	const previous = server.server.onclose;

	server.server.onclose = (): void => {
		calls.stopAll();
		previous?.();
	};

	return calls;
}

/** Appended to every tool's inputSchema so a re-invocation can carry the approved confirmations (MRTR). */
const APPROVED_FIELD = z.array(z.string()).optional().describe("Internal (MRTR): confirmation prompts the user has approved; supply when re-invoking after a CONFIRMATION REQUIRED result.");

// The SDK RegisteredTool handle per name per server, kept so a tool can be UPDATED in place later (updateTool), or
// removed (removeTool), rather than only added. WeakMap-keyed on the server so it's collected with it.
interface ToolHandle {
	"update": (updates: Record<string, unknown>) => void;
	"remove": () => void;
}

const registeredTools = new WeakMap<McpServer, Map<string, ToolHandle>>();

function registryFor(server: McpServer): Map<string, ToolHandle> {
	let registry = registeredTools.get(server);

	if (registry === undefined) {
		registry = new Map();
		registeredTools.set(server, registry);
	}

	return registry;
}

/** Register a tool whose live definition comes from `resolve` (fixed for stdio, hot-reloaded for the bridge). */
export function registerResolvingTool(server: McpServer, name: string, config: McpTool["config"], resolve: () => McpTool | undefined | Promise<McpTool | undefined>): void {
	if (config.yieldMs !== undefined) {
		callsOf(server);
	}

	const inputSchema = {
		...(config.inputSchema ?? {}),
		"_approved": APPROVED_FIELD
	};
	// eslint-disable-next-line ts/no-explicit-any -- The SDK types a tool's config by its zod shape, which a tool's plain inputSchema record isn't.
	const registered = server.registerTool(name, { ...config, "inputSchema": inputSchema } as any, makeToolCallback(server, name, resolve));

	registryFor(server).set(name, registered);
}

/** Register one tool on a server, wrapping its handler with error handling + the confirmation context. */
export function registerTool(server: McpServer, tool: McpTool): void {
	registerResolvingTool(server, tool.name, tool.config, () => tool);
}

/**
 * Upsert a tool on the LIVE server: if `tool.name` is already registered, UPDATE its definition in place
 * (title/description/input schema/handler) and notify the client (tools/list_changed); otherwise add it
 * fresh. Lets a re-derived tool (e.g. now paginated → a different handler + schema) replace the running one
 * with no restart. Falls back to a fresh registration if the name isn't tracked (e.g. a stale handle).
 */
export function updateTool(server: McpServer, tool: McpTool): void {
	const existing = registryFor(server).get(tool.name);

	if (existing === undefined) {
		registerTool(server, tool);

		return;
	}

	if (tool.config.yieldMs !== undefined) {
		callsOf(server);
	}

	existing.update({
		"title": tool.config.title,
		"description": tool.config.description,
		"paramsSchema": {
			...(tool.config.inputSchema ?? {}),
			"_approved": APPROVED_FIELD
		},
		"callback": makeToolCallback(server, tool.name, () => tool)
	});
}

/** Remove tool `name` from the LIVE server and notify the client (tools/list_changed) — e.g. a tool whose provider
 *  went away. Returns whether it was registered (through this module). */
export function removeTool(server: McpServer, name: string): boolean {
	const registry = registryFor(server);
	const existing = registry.get(name);

	if (existing === undefined) {
		return false;
	}

	existing.remove();
	registry.delete(name);

	return true;
}

/** The names of the tools registered on `server` through this module (registerTool / updateTool). */
export function toolNames(server: McpServer): string[] {
	return [
		...registryFor(server).keys()
	];
}
