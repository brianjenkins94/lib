// A browser's tty: nothing in a page is a terminal, so code that asks, as a color library does, is told no. Its streams
// are stubs, there so `instanceof tty.WriteStream` answers false rather than throwing.

export function isatty(_descriptor?: number) {
	return false;
}

function stub(): never {
	throw new Error("Not yet implemented.");
}

export { stub as ReadStream, stub as WriteStream };

export default {
	"isatty": isatty,
	"ReadStream": stub,
	"WriteStream": stub
};
