// Node 18.19's own streams, the Node.js organization's port, with the web stream conversions it leaves out.
import Stream from "readable-stream";
import { isEntry } from "./internal";

export const { addAbortSignal, compose, destroy, Duplex, finished, isDisturbed, isErrored, isReadable, PassThrough, pipeline, Readable, Transform, Writable } = Stream;

type Settled = (error?: Error | null) => void;

// (a web stream's reason can be anything, and a Node stream is destroyed with an error)
function errorOf(reason: unknown): Error | undefined {
	if (reason === undefined || reason instanceof Error) {
		return reason as Error | undefined;
	}

	return new Error(String(reason));
}

function settling(promise: Promise<unknown>, settled: Settled): void {
	promise.then(function() {
		settled();
	}, settled);
}

// A Node stream read as a web one: paused while nothing asks for more, a Buffer's chunk given as a plain Uint8Array.
function readableToWeb(readable: InstanceType<typeof Readable>, options: { "strategy"?: QueuingStrategy } = {}): ReadableStream {
	const objects = readable.readableObjectMode;

	return new ReadableStream({
		"start": function(controller) {
			let over = false;

			readable.pause();
			finished(readable, { "writable": false }, function(error) {
				if (over) {
					return;
				}

				over = true;

				if (error === undefined || error === null) {
					controller.close();
				} else {
					controller.error(error);
				}
			});
			readable.on("data", function(chunk: unknown) {
				controller.enqueue(Buffer.isBuffer(chunk) && !objects
					? new Uint8Array(chunk)
					: chunk);

				if (controller.desiredSize <= 0) {
					readable.pause();
				}
			});
		},
		"pull": function() {
			readable.resume();
		},
		"cancel": function(reason) {
			destroy(readable, errorOf(reason));
		}
	}, options.strategy ?? {
		"highWaterMark": readable.readableHighWaterMark,
		...objects
			? {}
			: {
					"size": (chunk?: { "byteLength"?: number }) => chunk?.byteLength ?? 1
				}
	});
}

function readingOf(reader: ReadableStreamDefaultReader) {
	return function(this: InstanceType<typeof Readable>) {
		reader.read().then(({ done, value }) => {
			this.push(done
				? null
				: value);
		}, (error: unknown) => {
			destroy(this, errorOf(error));
		});
	};
}

function writingOf(writer: WritableStreamDefaultWriter) {
	return {
		"write": function(chunk: unknown, _encoding: string, settled: Settled) {
			settling(writer.ready.then(async () => writer.write(chunk)), settled);
		},
		"final": function(settled: Settled) {
			settling(writer.close(), settled);
		}
	};
}

function readableFromWeb(stream: ReadableStream, options = {}): InstanceType<typeof Readable> {
	const reader = stream.getReader();

	return new Readable({
		...options,
		"read": readingOf(reader),
		"destroy": function(error: Error | null, settled: Settled) {
			// (one read to its end has nothing left to cancel, and one that errored says so by its own error)
			reader.cancel(error).then(() => {
				settled(error);
			}, () => {
				settled(error);
			});
		}
	});
}

// A Node stream written as a web one, each write waiting for its drain.
function writableToWeb(writable: InstanceType<typeof Writable>): WritableStream {
	let failed: ((error: unknown) => void) | undefined;

	return new WritableStream({
		"start": function(controller) {
			finished(writable, { "readable": false }, function(error) {
				if (error !== undefined && error !== null) {
					controller.error(error);
					failed?.(error);
				}
			});
		},
		"write": async function(chunk) {
			if (writable.write(chunk)) {
				return;
			}

			await new Promise<void>(function(resolve, reject) {
				failed = reject;
				writable.once("drain", resolve);
			});
		},
		"close": async function() {
			await new Promise<void>(function(resolve, reject) {
				failed = reject;
				writable.end(resolve);
			});
		},
		"abort": function(reason) {
			destroy(writable, errorOf(reason));
		}
	}, {
		"highWaterMark": writable.writableHighWaterMark,
		...writable.writableObjectMode
			? {}
			: {
					"size": (chunk: { "byteLength"?: number; "length"?: number }) => chunk?.byteLength ?? chunk?.length ?? 1
				}
	});
}

function writableFromWeb(stream: WritableStream, options = {}): InstanceType<typeof Writable> {
	const writer = stream.getWriter();

	return new Writable({
		...options,
		...writingOf(writer),
		"destroy": function(error: Error | null, settled: Settled) {
			if (error === null) {
				settled();
			} else {
				writer.abort(error).then(() => {
					settled(error);
				}, () => {
					settled(error);
				});
			}
		}
	});
}

Object.assign(Readable, { "toWeb": readableToWeb, "fromWeb": readableFromWeb });
Object.assign(Writable, { "toWeb": writableToWeb, "fromWeb": writableFromWeb });
Object.assign(Duplex, {
	"toWeb": (duplex: InstanceType<typeof Duplex>) => ({
		"readable": readableToWeb(duplex),
		"writable": writableToWeb(duplex as never)
	}),
	"fromWeb": function({ readable, writable }: { "readable": ReadableStream; "writable": WritableStream }, options = {}) {
		const reader = readable.getReader();
		const writer = writable.getWriter();

		return new Duplex({
			...options,
			"read": readingOf(reader),
			...writingOf(writer),
			"destroy": function(error: Error | null, settled: Settled) {
				void Promise.allSettled([
					reader.cancel(error),
					error === null
						? undefined
						: writer.abort(error)
				]).then(() => {
					settled(error);
				});
			}
		});
	}
});

export { Stream };

export default Stream;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const real = await import("node:stream");

	// Each conversion carries what Node's does, its chunks, its end and its error, both ways.
	async function said({ "Duplex": D, "PassThrough": P, "Readable": R, "Writable": W }: Pick<typeof real, "Duplex" | "PassThrough" | "Readable" | "Writable">): Promise<unknown[]> {
		const seen: unknown[] = [];
		const bytes = new P();

		bytes.end("héllo");
		seen.push(await new Response(R.toWeb(bytes) as never).text());
		seen.push(await R.fromWeb(R.toWeb(R.from([
			{ "a": 1 },
			{ "a": 2 }
		])), { "objectMode": true }).toArray());

		const broken = new R({
			"read": () => undefined
		});
		const reading = R.toWeb(broken).getReader().read();

		broken.destroy(new Error("broke"));
		seen.push(await reading.catch((error: unknown) => (error as Error).message));

		const cancelled = new R({
			"read": () => undefined
		});

		await R.toWeb(cancelled).cancel();
		seen.push(cancelled.destroyed);

		const written: string[] = [];
		const slow = new W({
			"highWaterMark": 1,
			"write": function(chunk, _encoding, done) {
				setTimeout(() => {
					written.push(String(chunk));
					done();
				}, 1);
			}
		});
		const writer = W.toWeb(slow).getWriter();

		await writer.write("a");
		await writer.write("b");
		await writer.close();
		seen.push([...written], slow.writableFinished);

		const onto = W.fromWeb(new WritableStream({
			"write": function(chunk) {
				written.push(new TextDecoder().decode(chunk as Uint8Array));
			},
			"close": () => {
				written.push("closed");
			}
		}) as never);

		onto.write("c");
		await new Promise<void>((resolve) => {
			onto.end("d", resolve);
		});
		seen.push(written);

		const upper = D.fromWeb(new TransformStream({
			"transform": function(chunk, controller) {
				controller.enqueue(new TextEncoder().encode(new TextDecoder().decode(chunk as Uint8Array).toUpperCase()));
			}
		}) as never);

		upper.end("said");
		seen.push(String(Buffer.concat(await upper.toArray())));

		return seen;
	}

	assert.deepEqual(await said({
		"Duplex": Duplex,
		"PassThrough": PassThrough,
		"Readable": Readable,
		"Writable": Writable
	}), await said(real));
}
