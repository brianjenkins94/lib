// Node 18.19's own streams, the Node.js organization's port.
import Stream from "readable-stream";

export const { addAbortSignal, compose, destroy, Duplex, finished, isDisturbed, isErrored, isReadable, PassThrough, pipeline, Readable, Transform, Writable } = Stream;

export { Stream };

export default Stream;
