import type { Disposition, Policy, Rule } from "./policy.js";

import * as path from "node:path";

import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";

import { policyPath, userPolicyPath } from "./layout.js";
import { parsePolicy, withRule } from "./policy.js";

// (empty where there's no file)
function policyIn(file: string): Policy {
	return parsePolicy(fs.existsSync(file)
		? fs.readFileSync(file)
		: "");
}

// (two spaces, as JSON is written in every repository, so its lint passes the file whoever wrote it)
function write(file: string, policy: Policy): void {
	fs.mkdirSync(path.dirname(file), { "recursive": true });
	fs.writeFileSync(file, JSON.stringify(policy, undefined, 2) + "\n");
}

export interface PolicyFile { "file": string; "rules": Rule[] }

// Each file's path is from the root, for saying whose rule decides a call.
export function policyFiles(root: string, user: string): { "mine": PolicyFile; "shared": PolicyFile } {
	const read = (file: string): PolicyFile => ({ "file": file, "rules": policyIn(`${root}/${file}`).rules });

	return {
		"mine": read(userPolicyPath(user)),
		"shared": read(policyPath())
	};
}

// The person's own rules, then the shared ones, then the caller's: the first that decides a call decides it.
export function policyOf(root: string, user: string, defaults: Rule[] = []): Policy {
	const { mine, shared } = policyFiles(root, user);

	return {
		"version": 1,
		"rules": [
			...mine.rules,
			...shared.rules,
			...defaults
		]
	};
}

// An answer kept always goes in the person's own file, never the shared one, which people write themselves.
export function keepAlways(root: string, user: string, capability: string, resource: string, disposition: Disposition, about: Record<string, string> = {}): void {
	const file = `${root}/${userPolicyPath(user)}`;

	write(file, withRule(policyIn(file), capability, resource, disposition, new Date().toISOString(), about));
}

const sameRule = (left: Rule, right: Rule): boolean => JSON.stringify([left.when, left.then]) === JSON.stringify([right.when, right.then]);

// `previous`, if it's the person's, is replaced in its place by `rule`; if it isn't, `rule` goes first, so it decides
// before the rest. With no `rule`, `previous` is taken out.
export function replaceRule(root: string, user: string, previous: Rule | undefined, rule: Rule | undefined): void {
	const file = `${root}/${userPolicyPath(user)}`;
	const policy = policyIn(file);
	const at = previous === undefined
		? -1
		: policy.rules.findIndex((each) => sameRule(each, previous));
	const made = rule === undefined
		? []
		: [
				{
					...rule,
					"added": new Date().toISOString()
				}
			];

	write(file, {
		"version": policy.version,
		"rules": at === -1
			? [
					...made,
					...policy.rules
				]
			: policy.rules.toSpliced(at, 1, ...made)
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { effectiveDisposition } = await import("./policy.js");
	const root = await fs.mkdtemp(path.join(fs.tmpdir(), "policy-files-"));
	const rule = (disposition: Disposition, resource: string): Rule => withRule({ "version": 1, "rules": [] }, "exec", resource, disposition).rules[0];
	const decided = (resource: string) => effectiveDisposition(policyOf(root, "ada", [
		rule("allow", "git status"),
		rule("allow", "git log")
	]), "exec", resource, true);

	try {
		// With no files, the caller's rules decide, and the rest is asked about.
		assert.deepEqual(["git status", "git push"].map(decided), ["allow", "review"]);

		// The shared file decides before the caller's rules, and the person's before both.
		await fs.mkdir(path.join(root, ".silo"));
		await fs.writeFile(path.join(root, policyPath()), JSON.stringify({
			"version": 1,
			"rules": [
				rule("deny", "git status"),
				rule("deny", "git log")
			]
		}));
		keepAlways(root, "ada", "exec", "git status", "skip");
		assert.deepEqual(["git status", "git log"].map(decided), ["skip", "deny"]);
		assert.equal(policyFiles(root, "ada").shared.rules.length, 2);
		assert.equal(policyFiles(root, "grace").mine.rules.length, 0);

		// A rule is replaced in its place, taken out, or, being no rule of theirs, put first.
		keepAlways(root, "ada", "exec", "git push", "allow");
		replaceRule(root, "ada", rule("skip", "git status"), rule("allow", "git status"));
		assert.deepEqual(["git status", "git push"].map(decided), ["allow", "allow"]);
		replaceRule(root, "ada", rule("allow", "git push"), undefined);
		assert.equal(decided("git push"), "review");
		replaceRule(root, "ada", rule("deny", "git log"), rule("allow", "git log"));
		assert.equal(decided("git log"), "allow");

		// Whichever tool wrote it last, the file is written the same way.
		assert.match(fs.readFileSync(path.join(root, userPolicyPath("ada"))), /^\{\n {2}"version": 1,/u);
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
