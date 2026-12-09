#!/usr/bin/env node

import type { SpawnOptionsWithoutStdio } from "node:child_process";
import { launch } from "@brianjenkins94/util/exec";

// SOURCE: https://github.com/sindresorhus/open/blob/main/index.js
export function open(target) {
	let command;
	const args = [];
	const options: SpawnOptionsWithoutStdio = {};

	if (process.platform === "darwin") {
		command = "open";

		args.push("-a", "google-chrome", target);
	} else if (process.platform === "win32") {
		command = `${process.env["SYSTEMROOT"] || process.env["windir"] || "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell`;

		args.push(
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-EncodedCommand"
		);

		options.windowsVerbatimArguments = true;

		const encodedArguments = ["Start"];

		// Double quote with double quotes to ensure the inner quotes are passed through.
		// Inner quotes are delimited for PowerShell interpretation with backticks.
		encodedArguments.push(`"\`"chrome\`""`, `"\`"${target}\`""`);

		// Using Base64-encoded command, accepted by PowerShell, to allow special characters.
		args.push(Buffer.from(encodedArguments.join(" "), "utf16le").toString("base64"));
	} else {
		command = "google-chrome";

		args.push(target);

		// `xdg-open` will block the process unless stdio is ignored
		// and it's detached from the parent even if it's unref'd.
		options.stdio = "ignore";
		options.detached = true;
	}

	return launch(command, args, options);
}
