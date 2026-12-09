import { isEntry } from "@brianjenkins94/util/env";
import { juvy } from "@brianjenkins94/util/juvy";
import { command, run } from "@brianjenkins94/util/juvy/cli";
import { log } from "@brianjenkins94/util/logger";
import { createExplorer } from "./server";

if (isEntry(import.meta)) {
	await run(command({
		"name": "private-repo-file-explorer",
		"description": "Browse a folder as if it were a public repo.",
		"config": juvy({
			"directory": {
				"format": String,
				"default": process.cwd(),
				"positional": true,
				"env": false,
				"doc": "The folder to browse (default: the current one)."
			},
			"port": {
				"format": "port",
				"default": 3000,
				"short": "p",
				"env": "PORT",
				"doc": "Port to listen on."
			}
		}),
		"handler": function(config) {
			const port = config.get("port");

			createExplorer(config.get("directory")).listen({ "port": port, "host": "localhost" }, function() {
				log.info("Listening on http://localhost:" + port + "/");
			});
		}
	}), { "exit": false });
}
