import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";

class ReadLineStream extends Readable {
	private readonly _readStream;

	public constructor(readStream, options = {}) {
		super(options);

		this._readStream = readStream;
		this._readStream._readableState.highWaterMark = 1;

		readStream.on("readable", () => {
			super.read(0);
		});
	}

	// eslint-disable-next-line ts/naming-convention -- Node's `Readable` calls this method by this name.
	public override async _read(size: number): Promise<void> {
		const readline = createInterface({
			"input": this._readStream
		});

		readline.on("line", (line) => {
			if (line !== "\n") {
				super.emit("line", line);
			}
		});

		for await (const chunk of this._readStream) {
			// Read to the end; readline emits the lines.
		}
	}
}

export function createReadLineStream(readStream, options = {}) {
	return new ReadLineStream(readStream, options);
}

class WriteMemoryStream extends Writable {
	public data = "";
	private readonly _decoder = new TextDecoder();

	public constructor(options = {}) {
		super(options);
	}

	// eslint-disable-next-line ts/naming-convention -- Node's `Writable` calls this method by this name.
	public override _write(chunk: Uint8Array, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
		try {
			this.data += this._decoder.decode(chunk, { "stream": true });

			callback();
		} catch (error) {
			callback(error);
		}
	}
}

export function createWriteMemoryStream(options) {
	return new WriteMemoryStream(options);
}
