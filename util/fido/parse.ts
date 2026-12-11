// Content-negotiated response-body parsing: sniff Content-Type and attach json()/text()/xml()
// accessors (JSON, plain text, or SAX-parsed XML). Extracted from fido's core — no fido/network deps.

let SaxesParser;

// FROM: https://github.com/tomas/needle/blob/cfc51beac3c209d7eeca2f1ba546f67d9aa780ea/lib/parsers.js#L9
function parseXml(xmlString) {
	const parser = new SaxesParser();

	return new Promise(function(resolve, reject) {
		let object;
		let current;

		parser.on("error", function(error: Error) {
			reject(error);
		});

		parser.on("text", function(text) {
			if (current !== undefined) {
				current.value += text;
			}
		});

		parser.on("opentag", function({ name, attributes }) {
			const element = {
				"name": name ?? "",
				"value": "",
				"attributes": attributes
			};

			if (current !== undefined) {
				element["parent"] = current;

				current["children"] ??= [];

				current.children.push(element);
			} else {
				object = element;
			}

			current = element;
		});

		parser.on("closetag", function() {
			if (current.parent !== undefined) {
				const previous = current;

				current = current.parent;

				delete previous.parent;
			}
		});

		parser.on("end", function() {
			resolve(object);
		});

		parser.write(xmlString).close();
	});
}

// eslint-disable-next-line complexity, ts/no-explicit-any -- Each branch parses one content type, and the body is whatever the response held, which `unknown` would make every caller cast.
export async function attemptParse(response: Response): Promise<any> {
	const arrayBuffer = response.arrayBuffer();

	let body;

	response.arrayBuffer = async function() {
		return arrayBuffer;
	};

	let contentType = response.headers?.get("Content-Type");
	const contentLength = response.headers.get("Content-Length");

	if (contentType === undefined && parseInt(contentLength) > 0) {
		body = new TextDecoder().decode(await arrayBuffer);

		if (/[^\r\n\x20-\x7E]/ui.test(body)) {
			contentType = "text/plain";
		}
	}

	const mimeType = contentType?.split(";")[0].trim();

	if (mimeType?.endsWith("json")) {
		try {
			// eslint-disable-next-line require-atomic-updates -- `body` is this call's own, so nothing else writes it across the await.
			body ??= JSON.parse(new TextDecoder().decode(await arrayBuffer));

			// eslint-disable-next-line ts/require-await -- It stands in for Response's own method, which returns a Promise.
			response.json = async function() {
				return body;
			};

			// eslint-disable-next-line ts/require-await -- It stands in for Response's own method, which returns a Promise.
			response.text = async function() {
				return JSON.stringify(body, undefined, 2);
			};
		} catch (error) { }
	} else if (mimeType?.startsWith("text") && !mimeType?.endsWith("xml")) {
		// eslint-disable-next-line require-atomic-updates -- `body` is this call's own, so nothing else writes it across the await.
		body ??= new TextDecoder().decode(await arrayBuffer);

		// eslint-disable-next-line ts/require-await -- It stands in for Response's own method, which returns a Promise.
		response.json = async function() {
			return JSON.parse(body);
		};

		// eslint-disable-next-line ts/require-await -- It stands in for Response's own method, which returns a Promise.
		response.text = async function() {
			return body;
		};
	} else if (SaxesParser !== null && mimeType?.endsWith("xml")) {
		try {
			// eslint-disable-next-line require-atomic-updates -- Two parses racing here import the same parser, or both find it missing, so either write is the same.
			SaxesParser ??= (await import(/*! @external */ "saxes"))["default"]["SaxesParser"];

			// eslint-disable-next-line require-atomic-updates -- `body` is this call's own, so nothing else writes it across the await.
			body ??= new TextDecoder().decode(await arrayBuffer);

			body = parseXml(body);

			// eslint-disable-next-line ts/require-await -- It returns a Promise like Response's json() and text() beside it.
			response["xml"] = async function() {
				return body;
			};
		} catch (error) {
			// eslint-disable-next-line require-atomic-updates -- Two parses racing here import the same parser, or both find it missing, so either write is the same.
			SaxesParser = null;
		}
	}

	return body;
}
