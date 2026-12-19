// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

/* eslint-disable no-plusplus, no-eq-null, new-cap, consistent-this, ts/no-this-alias, ts/prefer-for-of -- Node's own code, kept as Node writes it, so the port can be read against Node's */

import { kMaxLength } from "node:buffer";
import { finished, Transform } from "node:stream";
import {
	zlibDeflate,
	zlibDeflateEnd,
	zlibDeflateInit2,
	zlibDeflateReset,
	zlibDeflateSetDictionary,
	zlibInflate,
	zlibInflateEnd,
	zlibInflateInit2,
	zlibInflateReset,
	zlibInflateSetDictionary,
	ZStream
} from "pako";
import {
	checkRangesOrGetDefault,
	ErrBrotliInvalidParam,
	ErrBufferTooLarge,
	ErrInvalidArgType,
	ErrOutOfRange,
	ErrTrailingJunkAfterStreamEnd,
	ErrZstdInvalidParam,
	genericNodeError,
	isEntry,
	validateBoolean,
	validateFiniteNumber,
	validateFunction,
	validateUint32
} from "./internal";

// (Node 24's, as its zlib build gives them)
const constants = {
	"Z_NO_FLUSH": 0,
	"Z_PARTIAL_FLUSH": 1,
	"Z_SYNC_FLUSH": 2,
	"Z_FULL_FLUSH": 3,
	"Z_FINISH": 4,
	"Z_BLOCK": 5,
	"Z_OK": 0,
	"Z_STREAM_END": 1,
	"Z_NEED_DICT": 2,
	"Z_ERRNO": -1,
	"Z_STREAM_ERROR": -2,
	"Z_DATA_ERROR": -3,
	"Z_MEM_ERROR": -4,
	"Z_BUF_ERROR": -5,
	"Z_VERSION_ERROR": -6,
	"Z_NO_COMPRESSION": 0,
	"Z_BEST_SPEED": 1,
	"Z_BEST_COMPRESSION": 9,
	"Z_DEFAULT_COMPRESSION": -1,
	"Z_FILTERED": 1,
	"Z_HUFFMAN_ONLY": 2,
	"Z_RLE": 3,
	"Z_FIXED": 4,
	"Z_DEFAULT_STRATEGY": 0,
	"ZLIB_VERNUM": 4897,
	"DEFLATE": 1,
	"INFLATE": 2,
	"GZIP": 3,
	"GUNZIP": 4,
	"DEFLATERAW": 5,
	"INFLATERAW": 6,
	"UNZIP": 7,
	"BROTLI_DECODE": 8,
	"BROTLI_ENCODE": 9,
	"ZSTD_DECOMPRESS": 11,
	"ZSTD_COMPRESS": 10,
	"Z_MIN_WINDOWBITS": 8,
	"Z_MAX_WINDOWBITS": 15,
	"Z_DEFAULT_WINDOWBITS": 15,
	"Z_MIN_CHUNK": 64,
	"Z_MAX_CHUNK": Infinity,
	"Z_DEFAULT_CHUNK": 16384,
	"Z_MIN_MEMLEVEL": 1,
	"Z_MAX_MEMLEVEL": 9,
	"Z_DEFAULT_MEMLEVEL": 8,
	"Z_MIN_LEVEL": -1,
	"Z_MAX_LEVEL": 9,
	"Z_DEFAULT_LEVEL": -1,
	"BROTLI_OPERATION_PROCESS": 0,
	"BROTLI_OPERATION_FLUSH": 1,
	"BROTLI_OPERATION_FINISH": 2,
	"BROTLI_OPERATION_EMIT_METADATA": 3,
	"BROTLI_PARAM_MODE": 0,
	"BROTLI_MODE_GENERIC": 0,
	"BROTLI_MODE_TEXT": 1,
	"BROTLI_MODE_FONT": 2,
	"BROTLI_DEFAULT_MODE": 0,
	"BROTLI_PARAM_QUALITY": 1,
	"BROTLI_MIN_QUALITY": 0,
	"BROTLI_MAX_QUALITY": 11,
	"BROTLI_DEFAULT_QUALITY": 11,
	"BROTLI_PARAM_LGWIN": 2,
	"BROTLI_MIN_WINDOW_BITS": 10,
	"BROTLI_MAX_WINDOW_BITS": 24,
	"BROTLI_LARGE_MAX_WINDOW_BITS": 30,
	"BROTLI_DEFAULT_WINDOW": 22,
	"BROTLI_PARAM_LGBLOCK": 3,
	"BROTLI_MIN_INPUT_BLOCK_BITS": 16,
	"BROTLI_MAX_INPUT_BLOCK_BITS": 24,
	"BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING": 4,
	"BROTLI_PARAM_SIZE_HINT": 5,
	"BROTLI_PARAM_LARGE_WINDOW": 6,
	"BROTLI_PARAM_NPOSTFIX": 7,
	"BROTLI_PARAM_NDIRECT": 8,
	"BROTLI_DECODER_RESULT_ERROR": 0,
	"BROTLI_DECODER_RESULT_SUCCESS": 1,
	"BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT": 2,
	"BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT": 3,
	"BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION": 0,
	"BROTLI_DECODER_PARAM_LARGE_WINDOW": 1,
	"BROTLI_DECODER_NO_ERROR": 0,
	"BROTLI_DECODER_SUCCESS": 1,
	"BROTLI_DECODER_NEEDS_MORE_INPUT": 2,
	"BROTLI_DECODER_NEEDS_MORE_OUTPUT": 3,
	"BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE": -1,
	"BROTLI_DECODER_ERROR_FORMAT_RESERVED": -2,
	"BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE": -3,
	"BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET": -4,
	"BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME": -5,
	"BROTLI_DECODER_ERROR_FORMAT_CL_SPACE": -6,
	"BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE": -7,
	"BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT": -8,
	"BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1": -9,
	"BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2": -10,
	"BROTLI_DECODER_ERROR_FORMAT_TRANSFORM": -11,
	"BROTLI_DECODER_ERROR_FORMAT_DICTIONARY": -12,
	"BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS": -13,
	"BROTLI_DECODER_ERROR_FORMAT_PADDING_1": -14,
	"BROTLI_DECODER_ERROR_FORMAT_PADDING_2": -15,
	"BROTLI_DECODER_ERROR_FORMAT_DISTANCE": -16,
	"BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH": -17,
	"BROTLI_DECODER_ERROR_COMPOUND_DICTIONARY": -18,
	"BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET": -19,
	"BROTLI_DECODER_ERROR_INVALID_ARGUMENTS": -20,
	"BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES": -21,
	"BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS": -22,
	"BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP": -25,
	"BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1": -26,
	"BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2": -27,
	"BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES": -30,
	"BROTLI_DECODER_ERROR_UNREACHABLE": -31,
	"ZSTD_e_continue": 0,
	"ZSTD_e_flush": 1,
	"ZSTD_e_end": 2,
	"ZSTD_fast": 1,
	"ZSTD_dfast": 2,
	"ZSTD_greedy": 3,
	"ZSTD_lazy": 4,
	"ZSTD_lazy2": 5,
	"ZSTD_btlazy2": 6,
	"ZSTD_btopt": 7,
	"ZSTD_btultra": 8,
	"ZSTD_btultra2": 9,
	"ZSTD_c_compressionLevel": 100,
	"ZSTD_c_windowLog": 101,
	"ZSTD_c_hashLog": 102,
	"ZSTD_c_chainLog": 103,
	"ZSTD_c_searchLog": 104,
	"ZSTD_c_minMatch": 105,
	"ZSTD_c_targetLength": 106,
	"ZSTD_c_strategy": 107,
	"ZSTD_c_enableLongDistanceMatching": 160,
	"ZSTD_c_ldmHashLog": 161,
	"ZSTD_c_ldmMinMatch": 162,
	"ZSTD_c_ldmBucketSizeLog": 163,
	"ZSTD_c_ldmHashRateLog": 164,
	"ZSTD_c_contentSizeFlag": 200,
	"ZSTD_c_checksumFlag": 201,
	"ZSTD_c_dictIDFlag": 202,
	"ZSTD_c_nbWorkers": 400,
	"ZSTD_c_jobSize": 401,
	"ZSTD_c_overlapLog": 402,
	"ZSTD_d_windowLogMax": 100,
	"ZSTD_CLEVEL_DEFAULT": 3,
	"ZSTD_error_no_error": 0,
	"ZSTD_error_GENERIC": 1,
	"ZSTD_error_prefix_unknown": 10,
	"ZSTD_error_version_unsupported": 12,
	"ZSTD_error_frameParameter_unsupported": 14,
	"ZSTD_error_frameParameter_windowTooLarge": 16,
	"ZSTD_error_corruption_detected": 20,
	"ZSTD_error_checksum_wrong": 22,
	"ZSTD_error_literals_headerWrong": 24,
	"ZSTD_error_dictionary_corrupted": 30,
	"ZSTD_error_dictionary_wrong": 32,
	"ZSTD_error_dictionaryCreation_failed": 34,
	"ZSTD_error_parameter_unsupported": 40,
	"ZSTD_error_parameter_combination_unsupported": 41,
	"ZSTD_error_parameter_outOfBound": 42,
	"ZSTD_error_tableLog_tooLarge": 44,
	"ZSTD_error_maxSymbolValue_tooLarge": 46,
	"ZSTD_error_maxSymbolValue_tooSmall": 48,
	"ZSTD_error_stabilityCondition_notRespected": 50,
	"ZSTD_error_stage_wrong": 60,
	"ZSTD_error_init_missing": 62,
	"ZSTD_error_memory_allocation": 64,
	"ZSTD_error_workSpace_tooSmall": 66,
	"ZSTD_error_dstSize_tooSmall": 70,
	"ZSTD_error_srcSize_wrong": 72,
	"ZSTD_error_dstBuffer_null": 74,
	"ZSTD_error_noForwardProgress_destFull": 80,
	"ZSTD_error_noForwardProgress_inputEmpty": 82
};

// The binding: what Node's internalBinding("zlib") does in C++ (src/node_zlib.cc), on pako, a port of zlib itself

const owner_symbol = Symbol("owner_symbol");

const {
	Z_OK,
	Z_STREAM_END,
	Z_NEED_DICT,
	Z_DATA_ERROR,
	Z_STREAM_ERROR,
	Z_BUF_ERROR,
	Z_NO_FLUSH,
	Z_FINISH,
	DEFLATE,
	INFLATE,
	GZIP,
	GUNZIP,
	DEFLATERAW,
	INFLATERAW,
	UNZIP
} = constants;

// (node_zlib_mode's, for a stream that's closed or failed to start)
const NONE = 0;

type FlushMode = Parameters<typeof zlibDeflate>[1];

const GZIP_HEADER_ID1 = 0x1F;
const GZIP_HEADER_ID2 = 0x8B;

function ZlibStrerror(err) {
	for (const code of [
		"Z_OK",
		"Z_STREAM_END",
		"Z_NEED_DICT",
		"Z_ERRNO",
		"Z_STREAM_ERROR",
		"Z_DATA_ERROR",
		"Z_MEM_ERROR",
		"Z_BUF_ERROR",
		"Z_VERSION_ERROR"
	]) {
		if (constants[code] === err) {
			return code;
		}
	}

	return "Z_UNKNOWN_ERROR";
}

function bytesOf(view) {
	return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

// (Node's CompressionStream<ZlibContext>: the stream's write bookkeeping and zlib's state, as one)
class BindingZlib {
	public mode;
	public strm = new ZStream();
	public err = Z_OK;
	public flush: FlushMode;
	public level;
	public windowBits;
	public memLevel;
	public strategy;
	public dictionary = new Uint8Array(0);
	public rejectGarbageAfterEnd = false;
	public gzipIdBytesRead = 0;
	public streamComplete = true;
	public outputEmitted = false;
	public zlibInitDone = false;
	public writeResult;
	public writeCallback;
	public writeInProgress = false;
	public pendingClose = false;
	public onerror;

	public constructor(mode) {
		this.mode = mode;
	}

	public init(windowBits, level, memLevel, strategy, writeResult, writeCallback, dictionary, rejectGarbageAfterEnd = false) {
		this.writeResult = writeResult;
		this.writeCallback = writeCallback;

		this.level = level;
		this.windowBits = windowBits;
		this.memLevel = memLevel;
		this.strategy = strategy;
		this.rejectGarbageAfterEnd = rejectGarbageAfterEnd;

		this.flush = Z_NO_FLUSH as FlushMode;

		this.err = Z_OK;
		this.streamComplete = true;
		this.outputEmitted = false;

		if (this.mode === GZIP || this.mode === GUNZIP) {
			this.windowBits += 16;
		}

		if (this.mode === UNZIP) {
			this.windowBits += 32;
		}

		if (this.mode === DEFLATERAW || this.mode === INFLATERAW) {
			this.windowBits *= -1;
		}

		this.dictionary = dictionary === undefined
			? new Uint8Array(0)
			: bytesOf(dictionary).slice();
	}

	public params(level, strategy) {
		// (pako has no deflateParams)
		throw new Error("Not yet implemented.");
	}

	public reset() {
		if (this.writeInProgress) {
			throw new Error("Cannot reset zlib stream while a write is in progress");
		}

		const error = this.resetStream();

		if (error !== undefined) {
			this.emitError(error);
		}
	}

	public close() {
		if (this.writeInProgress) {
			this.pendingClose = true;

			return;
		}

		this.pendingClose = false;

		if (!this.zlibInitDone) {
			this.dictionary = new Uint8Array(0);
			this.mode = NONE;

			return;
		}

		if (this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW) {
			zlibDeflateEnd(this.strm);
		} else if (this.mode === INFLATE || this.mode === GUNZIP || this.mode === INFLATERAW || this.mode === UNZIP) {
			zlibInflateEnd(this.strm);
		}

		this.mode = NONE;
		this.dictionary = new Uint8Array(0);
	}

	// (Node does the work on its thread pool and calls back on a later turn; here it's done on a microtask)
	public write(flush, input, inOff, inLen, out, outOff, outLen) {
		this.setBuffers(flush, input, inOff, inLen, out, outOff, outLen);

		queueMicrotask(() => {
			this.work();

			this.writeInProgress = false;

			if (!this.checkError()) {
				return;
			}

			this.updateWriteResult();

			this.writeCallback();

			if (this.pendingClose) {
				this.close();
			}
		});
	}

	public writeSync(flush, input, inOff, inLen, out, outOff, outLen) {
		this.setBuffers(flush, input, inOff, inLen, out, outOff, outLen);

		this.work();

		if (this.checkError()) {
			this.updateWriteResult();
			this.writeInProgress = false;
		}
	}

	public setBuffers(flush, input, inOff, inLen, out, outOff, outLen) {
		this.writeInProgress = true;

		this.strm.input = input === null
			? new Uint8Array(0)
			: bytesOf(input);
		this.strm.next_in = input === null
			? 0
			: inOff;
		this.strm.avail_in = input === null
			? 0
			: inLen;
		this.strm.output = bytesOf(out);
		this.strm.next_out = outOff;
		this.strm.avail_out = outLen;

		this.flush = flush;
	}

	public updateWriteResult() {
		this.writeResult[0] = this.strm.avail_out;
		this.writeResult[1] = this.strm.avail_in;
	}

	public work() {
		const firstInitCall = this.initZlib();

		if (firstInitCall && this.err !== Z_OK) {
			return;
		}

		const { strm } = this;

		// If the avail_out is left at 0, then it means that it ran out
		// of room.  If there was avail_out left over, then it means
		// that all of the input was consumed.
		if (this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW) {
			const outBefore = strm.avail_out;

			this.err = zlibDeflate(strm, this.flush);

			if (outBefore > strm.avail_out) {
				this.outputEmitted = true;
			}

			if (this.err === Z_STREAM_END) {
				this.streamComplete = true;
				this.outputEmitted = false;
			} else if (this.err === Z_OK || this.err === Z_BUF_ERROR) {
				this.streamComplete = false;
			}

			return;
		}

		if (this.mode === UNZIP) {
			this.detectGzip();
		}

		this.err = zlibInflate(strm, this.flush);

		// If data was encoded with dictionary (INFLATERAW will have it set in
		// SetDictionary, don't repeat that here)
		if (this.mode !== INFLATERAW && this.err === Z_NEED_DICT && this.dictionary.length > 0) {
			// Load it
			this.err = zlibInflateSetDictionary(strm, this.dictionary);

			if (this.err === Z_OK) {
				// And try to decode again
				this.err = zlibInflate(strm, this.flush);
			} else if (this.err === Z_DATA_ERROR) {
				// Both inflateSetDictionary() and inflate() return Z_DATA_ERROR.
				// Make it possible for After() to tell a bad dictionary from bad
				// input.
				this.err = Z_NEED_DICT;
			}
		}

		while (strm.avail_in > 0 && this.mode === GUNZIP && this.err === Z_STREAM_END && !this.rejectGarbageAfterEnd && strm.input[strm.next_in] !== 0x00) {
			// Bytes remain in input buffer. Perhaps this is another compressed
			// member in the same archive, or just trailing garbage.
			// Trailing zero bytes are okay, though, since they are frequently
			// used for padding.
			this.resetStream();
			this.err = zlibInflate(strm, this.flush);
		}
	}

	// (UNZIP becomes GUNZIP or INFLATE once it has read gzip's magic bytes, or something else)
	public detectGzip() {
		const { strm } = this;
		let next = strm.avail_in > 0
			? strm.next_in
			: undefined;

		if (this.gzipIdBytesRead === 0) {
			if (next === undefined) {
				return;
			}

			if (strm.input[next] !== GZIP_HEADER_ID1) {
				this.mode = INFLATE;

				return;
			}

			this.gzipIdBytesRead = 1;
			next++;

			if (strm.avail_in === 1) {
				// The only available byte was already read.
				return;
			}
		}

		if (next === undefined) {
			return;
		}

		if (strm.input[next] === GZIP_HEADER_ID2) {
			this.gzipIdBytesRead = 2;
			this.mode = GUNZIP;
		} else {
			// There is no actual difference between INFLATE and INFLATERAW
			// (after initialization).
			this.mode = INFLATE;
		}
	}

	public errorFor(message) {
		return {
			"message": this.strm.msg === "" || this.strm.msg == null
				? message
				: this.strm.msg,
			"code": ZlibStrerror(this.err),
			"err": this.err
		};
	}

	public errorInfo() {
		// Acceptable error states depend on the type of zlib stream.
		switch (this.err) {
			case Z_OK:
			case Z_BUF_ERROR:
				if (this.strm.avail_out !== 0 && this.flush === Z_FINISH) {
					return this.errorFor("unexpected end of file");
				}

				return undefined;
			case Z_STREAM_END:
				// normal statuses, not fatal
				return undefined;
			case Z_NEED_DICT:
				return this.errorFor(this.dictionary.length === 0
					? "Missing dictionary"
					: "Bad dictionary");
			default:
				// something else.
				return this.errorFor("Zlib error");
		}
	}

	public checkError() {
		const error = this.errorInfo();

		if (error === undefined) {
			return true;
		}

		this.emitError(error);

		return false;
	}

	public emitError({ message, err, code }) {
		this.onerror(message, err, code);

		// no hope of rescue.
		this.writeInProgress = false;

		if (this.pendingClose) {
			this.close();
		}
	}

	public resetStream() {
		// deflateReset() is deflateEnd + deflateInit: a new stream. gzip emits a
		// wrapper header on the first write; those bytes cannot be taken back, so
		// refuse reset once an incomplete gzip member has emitted output.
		if (this.mode === GZIP && !this.streamComplete && this.outputEmitted) {
			return {
				"message": "Cannot reset a gzip stream with an incomplete member; end the stream or start a new gzip compressor",
				"code": "ERR_ZLIB_INCOMPLETE_FRAME",
				"err": Z_STREAM_ERROR
			};
		}

		const firstInitCall = this.initZlib();

		if (firstInitCall && this.err !== Z_OK) {
			return this.errorFor("Failed to init stream before reset");
		}

		this.err = Z_OK;

		if (this.mode === DEFLATE || this.mode === DEFLATERAW || this.mode === GZIP) {
			this.err = zlibDeflateReset(this.strm);
		} else if (this.mode === INFLATE || this.mode === INFLATERAW || this.mode === GUNZIP) {
			this.err = zlibInflateReset(this.strm);
		}

		if (this.err !== Z_OK) {
			return this.errorFor("Failed to reset stream");
		}

		this.streamComplete = true;
		this.outputEmitted = false;

		return this.setDictionary();
	}

	public initZlib() {
		if (this.zlibInitDone) {
			return false;
		}

		this.strm.msg = "";

		if (this.mode === DEFLATE || this.mode === GZIP || this.mode === DEFLATERAW) {
			this.err = zlibDeflateInit2(this.strm, this.level, 8, this.windowBits, this.memLevel, this.strategy);
		} else {
			this.err = zlibInflateInit2(this.strm, this.windowBits);
		}

		if (this.err !== Z_OK) {
			this.dictionary = new Uint8Array(0);
			this.mode = NONE;

			return true;
		}

		this.setDictionary();
		this.zlibInitDone = true;

		return true;
	}

	public setDictionary() {
		if (this.dictionary.length === 0) {
			return undefined;
		}

		this.err = Z_OK;

		if (this.mode === DEFLATE || this.mode === DEFLATERAW) {
			this.err = zlibDeflateSetDictionary(this.strm, this.dictionary);
		} else if (this.mode === INFLATERAW) {
			// The other inflate cases will have the dictionary set when inflate()
			// returns Z_NEED_DICT in Process()
			this.err = zlibInflateSetDictionary(this.strm, this.dictionary);
		}

		if (this.err !== Z_OK) {
			return this.errorFor("Failed to set dictionary");
		}

		return undefined;
	}
}

class BindingBrotliEncoder {
	public constructor(mode) {
		throw new Error("Not yet implemented.");
	}

	public init(params, writeResult, writeCallback, dictionary) {
		throw new Error("Not yet implemented.");
	}
}

class BindingBrotliDecoder {
	public constructor(mode) {
		throw new Error("Not yet implemented.");
	}

	public init(params, writeResult, writeCallback, dictionary) {
		throw new Error("Not yet implemented.");
	}
}

class BindingZstdCompress {
	public constructor() {
		throw new Error("Not yet implemented.");
	}

	public init(params, pledgedSrcSize, writeResult, writeCallback, dictionary, rejectGarbageAfterEnd) {
		throw new Error("Not yet implemented.");
	}
}

class BindingZstdDecompress {
	public constructor() {
		throw new Error("Not yet implemented.");
	}

	public init(params, pledgedSrcSize, writeResult, writeCallback, dictionary, rejectGarbageAfterEnd) {
		throw new Error("Not yet implemented.");
	}
}

// (zlib's CRC-32, which pako keeps to itself)
const crcTable = Uint32Array.from({ "length": 256 }, (_, n) => {
	let c = n;

	for (let k = 0; k < 8; k++) {
		c = c & 1
			? 0xEDB88320 ^ (c >>> 1)
			: c >>> 1;
	}

	return c;
});

function crc32Native(data, value) {
	const bytes = typeof data === "string"
		? Buffer.from(data)
		: bytesOf(data);
	let crc = value ^ -1;

	for (let i = 0; i < bytes.length; i++) {
		crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xFF];
	}

	return (crc ^ -1) >>> 0;
}

const binding = {
	"Zlib": BindingZlib,
	"BrotliEncoder": BindingBrotliEncoder,
	"BrotliDecoder": BindingBrotliDecoder,
	"ZstdCompress": BindingZstdCompress,
	"ZstdDecompress": BindingZstdDecompress,
	"crc32": crc32Native
};

// Node's lib/zlib.js

function assert(value, message?) {
	if (!value) {
		throw new Error(message ?? "Assertion failed");
	}
}

const isArrayBufferView = (value) => ArrayBuffer.isView(value);
const isUint8Array = (value) => value instanceof Uint8Array;
const isAnyArrayBuffer = (value) => value instanceof ArrayBuffer || (typeof SharedArrayBuffer === "function" && value instanceof SharedArrayBuffer);

const warned = new Set();

function deprecateInstantiation(target, code, ...args) {
	if (!warned.has(code)) {
		warned.add(code);
		process.emitWarning(`Instantiating ${target.name} without the 'new' keyword has been deprecated.`, "DeprecationWarning", code);
	}

	return new target(...args);
}

function assignFunctionName(name, fn) {
	Object.defineProperty(fn, "name", { "value": name });

	return fn;
}

const kFlushFlag = Symbol("kFlushFlag");
const kError = Symbol("kError");

const {
	// Zlib flush levels
	Z_BLOCK,
	Z_PARTIAL_FLUSH,
	Z_SYNC_FLUSH,
	Z_FULL_FLUSH,
	// Zlib option values
	Z_MIN_CHUNK,
	Z_MIN_WINDOWBITS,
	Z_MAX_WINDOWBITS,
	Z_MIN_LEVEL,
	Z_MAX_LEVEL,
	Z_MIN_MEMLEVEL,
	Z_MAX_MEMLEVEL,
	Z_DEFAULT_CHUNK,
	Z_DEFAULT_COMPRESSION,
	Z_DEFAULT_STRATEGY,
	Z_DEFAULT_WINDOWBITS,
	Z_DEFAULT_MEMLEVEL,
	Z_FIXED,
	// Node's compression stream modes (node_zlib_mode)
	BROTLI_DECODE,
	BROTLI_ENCODE,
	ZSTD_COMPRESS,
	ZSTD_DECOMPRESS,
	// Brotli operations (~flush levels)
	BROTLI_OPERATION_PROCESS,
	BROTLI_OPERATION_FLUSH,
	BROTLI_OPERATION_FINISH,
	BROTLI_OPERATION_EMIT_METADATA,
	// Zstd end directives (~flush levels)
	ZSTD_e_continue,
	ZSTD_e_flush,
	ZSTD_e_end
} = constants;

// Translation table for return codes.
const codes = {
	"Z_OK": constants.Z_OK,
	"Z_STREAM_END": constants.Z_STREAM_END,
	"Z_NEED_DICT": constants.Z_NEED_DICT,
	"Z_ERRNO": constants.Z_ERRNO,
	"Z_STREAM_ERROR": constants.Z_STREAM_ERROR,
	"Z_DATA_ERROR": constants.Z_DATA_ERROR,
	"Z_MEM_ERROR": constants.Z_MEM_ERROR,
	"Z_BUF_ERROR": constants.Z_BUF_ERROR,
	"Z_VERSION_ERROR": constants.Z_VERSION_ERROR
};

for (const ckey of Object.keys(codes)) {
	codes[codes[ckey]] = ckey;
}

Object.freeze(codes);

function zlibBuffer(engine, buffer, callback) {
	validateFunction(callback, "callback");

	// Streams do not support non-Uint8Array ArrayBufferViews yet. Convert it to a
	// Buffer without copying.
	if (isArrayBufferView(buffer) && !isUint8Array(buffer)) {
		buffer = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	} else if (isAnyArrayBuffer(buffer)) {
		buffer = Buffer.from(buffer);
	}

	engine.buffers = null;
	engine.nread = 0;
	engine.cb = callback;
	engine.on("data", zlibBufferOnData);
	engine.on("error", zlibBufferOnError);
	engine.on("end", zlibBufferOnEnd);
	engine.end(buffer);
}

function zlibBufferOnData(chunk) {
	if (!this.buffers) {
		this.buffers = [chunk];
	} else {
		this.buffers.push(chunk);
	}

	this.nread += chunk.length;

	if (this.nread > this._maxOutputLength) {
		this.close();
		this.removeAllListeners("end");
		this.cb(new ErrBufferTooLarge(this._maxOutputLength));
	}
}

function zlibBufferOnError(err) {
	this.removeAllListeners("end");
	this.cb(err);
}

function zlibBufferOnEnd() {
	let buf;

	if (this.nread === 0) {
		buf = Buffer.alloc(0);
	} else {
		const bufs = this.buffers;

		buf = (bufs.length === 1
			? bufs[0]
			: Buffer.concat(bufs, this.nread));
	}

	this.close();

	if (this._info) {
		this.cb(null, { "buffer": buf, "engine": this });
	} else {
		this.cb(null, buf);
	}
}

function zlibBufferSync(engine, buffer) {
	if (typeof buffer === "string") {
		buffer = Buffer.from(buffer);
	} else if (!isArrayBufferView(buffer)) {
		if (isAnyArrayBuffer(buffer)) {
			buffer = Buffer.from(buffer);
		} else {
			throw new ErrInvalidArgType("buffer", [
				"string",
				"Buffer",
				"TypedArray",
				"DataView",
				"ArrayBuffer"
			], buffer);
		}
	}

	buffer = processChunkSync(engine, buffer, engine._finishFlushFlag);

	if (engine._info) {
		return { "buffer": buffer, "engine": engine };
	}

	return buffer;
}

function zlibOnError(message, errno, code) {
	const self = this[owner_symbol];
	// There is no way to cleanly recover.
	// Continuing only obscures problems.

	let error;

	if (code === "ERR_TRAILING_JUNK_AFTER_STREAM_END") {
		error = new ErrTrailingJunkAfterStreamEnd();
	} else {
		error = genericNodeError(message, { "errno": errno, "code": code });
		error.errno = errno;
		error.code = code;
	}

	self.destroy(error);
	self[kError] = error;
}

const FLUSH_BOUND = [
	[Z_NO_FLUSH, Z_BLOCK],
	[BROTLI_OPERATION_PROCESS, BROTLI_OPERATION_EMIT_METADATA],
	[ZSTD_e_continue, ZSTD_e_end]
];
const FLUSH_BOUND_IDX_NORMAL = 0;
const FLUSH_BOUND_IDX_BROTLI = 1;
const FLUSH_BOUND_IDX_ZSTD = 2;

// The base class for all Zlib-style streams.
function ZlibBase(opts, mode, handle, { flush, finishFlush, fullFlush }) {
	let chunkSize = Z_DEFAULT_CHUNK;
	let maxOutputLength = kMaxLength;

	// The ZlibBase class is not exported to user land, the mode should only be
	// passed in by us.
	assert(typeof mode === "number");
	assert(mode >= DEFLATE && mode <= ZSTD_DECOMPRESS);

	let flushBoundIdx;

	if (mode === BROTLI_ENCODE || mode === BROTLI_DECODE) {
		flushBoundIdx = FLUSH_BOUND_IDX_BROTLI;
	} else if (mode === ZSTD_COMPRESS || mode === ZSTD_DECOMPRESS) {
		flushBoundIdx = FLUSH_BOUND_IDX_ZSTD;
	} else {
		flushBoundIdx = FLUSH_BOUND_IDX_NORMAL;
	}

	if (opts) {
		chunkSize = opts.chunkSize;

		if (!validateFiniteNumber(chunkSize, "options.chunkSize")) {
			chunkSize = Z_DEFAULT_CHUNK;
		} else if (chunkSize < Z_MIN_CHUNK) {
			throw new ErrOutOfRange("options.chunkSize", `>= ${Z_MIN_CHUNK}`, chunkSize);
		}

		flush = checkRangesOrGetDefault(opts.flush, "options.flush", FLUSH_BOUND[flushBoundIdx][0], FLUSH_BOUND[flushBoundIdx][1], flush);

		finishFlush = checkRangesOrGetDefault(opts.finishFlush, "options.finishFlush", FLUSH_BOUND[flushBoundIdx][0], FLUSH_BOUND[flushBoundIdx][1], finishFlush);

		maxOutputLength = checkRangesOrGetDefault(opts.maxOutputLength, "options.maxOutputLength", 1, kMaxLength, kMaxLength);

		if (opts.rejectGarbageAfterEnd !== undefined) {
			validateBoolean(opts.rejectGarbageAfterEnd, "options.rejectGarbageAfterEnd");
		}

		if (opts.encoding || opts.objectMode || opts.writableObjectMode || opts.decodeStrings === false) {
			opts = { ...opts };
			opts.encoding = null;
			opts.objectMode = false;
			opts.writableObjectMode = false;
			opts.decodeStrings = true;
		}
	}

	Transform.call(this, { "autoDestroy": true, ...opts });
	this[kError] = null;
	this.bytesWritten = 0;
	this._handle = handle;
	handle[owner_symbol] = this;
	// Used by processCallback() and zlibOnError()
	handle.onerror = zlibOnError;
	this._outBuffer = Buffer.allocUnsafe(chunkSize);
	this._outOffset = 0;

	this._chunkSize = chunkSize;
	this._defaultFlushFlag = flush;
	this._finishFlushFlag = finishFlush;
	this._defaultFullFlushFlag = fullFlush;
	this._flushBoundIdx = flushBoundIdx;
	this._info = opts?.info;
	this._maxOutputLength = maxOutputLength;

	this._rejectGarbageAfterEnd = opts?.rejectGarbageAfterEnd === true;
}

Object.setPrototypeOf(ZlibBase.prototype, Transform.prototype);
Object.setPrototypeOf(ZlibBase, Transform);

Object.defineProperty(ZlibBase.prototype, "_closed", {
	"configurable": true,
	"enumerable": true,
	"get": function() {
		return !this._handle;
	}
});

ZlibBase.prototype.reset = function() {
	assert(this._handle, "zlib binding closed");

	return this._handle.reset();
};

// This is the _flush function called by the transform class,
// internally, when the last chunk has been written.
ZlibBase.prototype._flush = function(callback) {
	this._transform(Buffer.alloc(0), "", callback);
};

// Force Transform compat behavior.
ZlibBase.prototype._final = function(callback) {
	callback();
};

// If a flush is scheduled while another flush is still pending, a way to figure
// out which one is the "stronger" flush is needed.
// This is currently only used to figure out which flush flag to use for the
// last chunk.
// Roughly, the following holds:
// Z_NO_FLUSH < Z_BLOCK < Z_PARTIAL_FLUSH <
//     Z_SYNC_FLUSH < Z_FULL_FLUSH < Z_FINISH
const flushiness = [];
const kFlushFlagList = [
	Z_NO_FLUSH,
	Z_BLOCK,
	Z_PARTIAL_FLUSH,
	Z_SYNC_FLUSH,
	Z_FULL_FLUSH,
	Z_FINISH
];

for (let i = 0; i < kFlushFlagList.length; i++) {
	flushiness[kFlushFlagList[i]] = i;
}

function maxFlush(a, b) {
	return flushiness[a] > flushiness[b]
		? a
		: b;
}

// Set up a list of 'special' buffers that can be written using .write()
// from the .flush() code as a way of introducing flushing operations into the
// write sequence.
const kFlushBuffers = [];

{
	const dummyArrayBuffer = new ArrayBuffer(0);

	for (const flushFlag of kFlushFlagList) {
		kFlushBuffers[flushFlag] = Buffer.from(dummyArrayBuffer);
		kFlushBuffers[flushFlag][kFlushFlag] = flushFlag;
	}
}

ZlibBase.prototype.flush = function(kind, callback) {
	if (typeof kind === "function" || (kind === undefined && !callback)) {
		callback = kind;
		kind = this._defaultFullFlushFlag;
	}

	kind = checkRangesOrGetDefault(kind, "kind", FLUSH_BOUND[this._flushBoundIdx][0], FLUSH_BOUND[this._flushBoundIdx][1], this._defaultFullFlushFlag);

	if (this.writableFinished) {
		if (callback) {
			process.nextTick(callback);
		}
	} else if (this.writableEnded) {
		if (callback) {
			this.once("end", callback);
		}
	} else {
		this.write(kFlushBuffers[kind], "", callback);
	}
};

ZlibBase.prototype.close = function(callback) {
	if (callback) {
		finished(this, callback);
	}

	this.destroy();
};

ZlibBase.prototype._destroy = function(err, callback) {
	_close(this);
	callback(err);
};

ZlibBase.prototype._transform = function(chunk, encoding, cb) {
	let flushFlag = this._defaultFlushFlag;

	// We use a 'fake' zero-length chunk to carry information about flushes from
	// the public API to the actual stream implementation.
	if (typeof chunk[kFlushFlag] === "number") {
		flushFlag = chunk[kFlushFlag];
	}

	// For the last chunk, also apply `_finishFlushFlag`.
	if (this.writableEnded && this.writableLength === chunk.byteLength) {
		flushFlag = maxFlush(flushFlag, this._finishFlushFlag);
	}

	processChunk(this, chunk, flushFlag, cb);
};

ZlibBase.prototype._processChunk = function(chunk, flushFlag, cb) {
	// _processChunk() is left for backwards compatibility
	if (typeof cb === "function") {
		processChunk(this, chunk, flushFlag, cb);
	} else {
		return processChunkSync(this, chunk, flushFlag);
	}
};

function processChunkSync(self, chunk, flushFlag) {
	let availInBefore = chunk.byteLength;
	let availOutBefore = self._chunkSize - self._outOffset;
	let inOff = 0;
	let availOutAfter;
	let availInAfter;

	const buffers = [];
	let nread = 0;
	let inputRead = 0;
	const state = self._writeState;
	const handle = self._handle;
	let buffer = self._outBuffer;
	let offset = self._outOffset;
	const chunkSize = self._chunkSize;

	let error;

	self.on("error", (er) => {
		error = er;
	});

	while (true) {
		handle.writeSync(flushFlag, chunk, inOff, availInBefore, buffer, offset, availOutBefore);

		if (error) {
			throw error;
		} else if (self[kError]) {
			throw self[kError];
		}

		availOutAfter = state[0];
		availInAfter = state[1];

		const inDelta = (availInBefore - availInAfter);

		inputRead += inDelta;

		const have = availOutBefore - availOutAfter;

		if (have > 0) {
			const out = buffer.slice(offset, offset + have);

			offset += have;
			buffers.push(out);
			nread += out.byteLength;

			if (nread > self._maxOutputLength) {
				_close(self);

				throw new ErrBufferTooLarge(self._maxOutputLength);
			}
		} else {
			assert(have === 0, "have should not go down");
		}

		// Exhausted the output buffer, or used all the input create a new one.
		if (availOutAfter === 0 || offset >= chunkSize) {
			availOutBefore = chunkSize;
			offset = 0;
			buffer = Buffer.allocUnsafe(chunkSize);
		}

		if (availOutAfter === 0) {
			// Not actually done. Need to reprocess.
			// Also, update the availInBefore to the availInAfter value,
			// so that if we have to hit it a third (fourth, etc.) time,
			// it'll have the correct byte counts.
			inOff += inDelta;
			availInBefore = availInAfter;
		} else {
			break;
		}
	}

	if (availInAfter > 0 && self._rejectGarbageAfterEnd) {
		_close(self);

		throw new ErrTrailingJunkAfterStreamEnd();
	}

	self.bytesWritten = inputRead;
	_close(self);

	if (nread === 0) {
		return Buffer.alloc(0);
	}

	return (buffers.length === 1
		? buffers[0]
		: Buffer.concat(buffers, nread));
}

function processChunk(self, chunk, flushFlag, cb) {
	const handle = self._handle;

	if (!handle) {
		process.nextTick(cb);

		return;
	}

	handle.buffer = chunk;
	handle.cb = cb;
	handle.availOutBefore = self._chunkSize - self._outOffset;
	handle.availInBefore = chunk.byteLength;
	handle.inOff = 0;
	handle.flushFlag = flushFlag;

	handle.write(flushFlag, chunk, 0, handle.availInBefore, self._outBuffer, self._outOffset, handle.availOutBefore);
}

function processCallback() {
	// This callback's context (`this`) is the `_handle` (ZCtx) object. It is
	// important to null out the values once they are no longer needed since
	// `_handle` can stay in memory long after the buffer is needed.
	const handle = this;
	const self = this[owner_symbol];
	const state = self._writeState;

	if (self.destroyed) {
		this.buffer = null;
		this.cb();

		return;
	}

	const availOutAfter = state[0];
	const availInAfter = state[1];

	const inDelta = handle.availInBefore - availInAfter;

	self.bytesWritten += inDelta;

	const have = handle.availOutBefore - availOutAfter;
	let streamBufferIsFull = false;

	if (have > 0) {
		const out = self._outBuffer.slice(self._outOffset, self._outOffset + have);

		self._outOffset += have;
		streamBufferIsFull = !self.push(out);
	} else {
		assert(have === 0, "have should not go down");
	}

	if (self.destroyed) {
		this.cb();

		return;
	}

	// Exhausted the output buffer, or used all the input create a new one.
	if (availOutAfter === 0 || self._outOffset >= self._chunkSize) {
		handle.availOutBefore = self._chunkSize;
		self._outOffset = 0;
		self._outBuffer = Buffer.allocUnsafe(self._chunkSize);
	}

	if (availOutAfter === 0) {
		// Not actually done. Need to reprocess.
		// Also, update the availInBefore to the availInAfter value,
		// so that if we have to hit it a third (fourth, etc.) time,
		// it'll have the correct byte counts.
		handle.inOff += inDelta;
		handle.availInBefore = availInAfter;

		if (!streamBufferIsFull) {
			this.write(handle.flushFlag, this.buffer, handle.inOff, handle.availInBefore, self._outBuffer, self._outOffset, self._chunkSize);
		} else {
			const oldRead = self._read;

			self._read = (n) => {
				self._read = oldRead;
				this.write(handle.flushFlag, this.buffer, handle.inOff, handle.availInBefore, self._outBuffer, self._outOffset, self._chunkSize);
				self._read(n);
			};
		}

		return;
	}

	if (availInAfter > 0) {
		// If we have more input that should be written, but we also have output
		// space available, that means that the compression library was not
		// interested in receiving more data, and in particular that the input
		// stream has ended early.
		// This applies to streams where we don't check data past the end of
		// what was consumed; that is, everything except Gunzip/Unzip.

		if (self._rejectGarbageAfterEnd) {
			const err = new ErrTrailingJunkAfterStreamEnd();

			self.destroy(err);
			this.cb(err);

			return;
		}

		self.push(null);
	}

	// Finished with the chunk.
	this.buffer = null;
	this.cb();
}

function _close(engine) {
	// Caller may invoke .close after a zlib error (which will null _handle)
	engine._handle?.close();
	engine._handle = null;
}

const zlibDefaultOpts = {
	"flush": Z_NO_FLUSH,
	"finishFlush": Z_FINISH,
	"fullFlush": Z_FULL_FLUSH
};

// Base class for all streams actually backed by zlib and using zlib-specific
// parameters.
function Zlib(opts, mode) {
	let windowBits = Z_DEFAULT_WINDOWBITS;
	let level = Z_DEFAULT_COMPRESSION;
	let memLevel = Z_DEFAULT_MEMLEVEL;
	let strategy = Z_DEFAULT_STRATEGY;
	let dictionary;

	if (opts) {
		// windowBits is special. On the compression side, 0 is an invalid value.
		// But on the decompression side, a value of 0 for windowBits tells zlib
		// to use the window size in the zlib header of the compressed stream.
		if ((opts.windowBits == null || opts.windowBits === 0) && (mode === INFLATE || mode === GUNZIP || mode === UNZIP)) {
			windowBits = 0;
		} else {
			// `{ windowBits: 8 }` is valid for deflate but not gzip.
			const min = Z_MIN_WINDOWBITS + (mode === GZIP
				? 1
				: 0);

			windowBits = checkRangesOrGetDefault(opts.windowBits, "options.windowBits", min, Z_MAX_WINDOWBITS, Z_DEFAULT_WINDOWBITS);
		}

		level = checkRangesOrGetDefault(opts.level, "options.level", Z_MIN_LEVEL, Z_MAX_LEVEL, Z_DEFAULT_COMPRESSION);

		memLevel = checkRangesOrGetDefault(opts.memLevel, "options.memLevel", Z_MIN_MEMLEVEL, Z_MAX_MEMLEVEL, Z_DEFAULT_MEMLEVEL);

		strategy = checkRangesOrGetDefault(opts.strategy, "options.strategy", Z_DEFAULT_STRATEGY, Z_FIXED, Z_DEFAULT_STRATEGY);

		dictionary = opts.dictionary;

		if (dictionary !== undefined && !isArrayBufferView(dictionary)) {
			if (isAnyArrayBuffer(dictionary)) {
				dictionary = Buffer.from(dictionary);
			} else {
				throw new ErrInvalidArgType("options.dictionary", [
					"Buffer",
					"TypedArray",
					"DataView",
					"ArrayBuffer"
				], dictionary);
			}
		}
	}

	const handle = new binding.Zlib(mode);

	// Ideally, we could let ZlibBase() set up _writeState. I haven't been able
	// to come up with a good solution that doesn't break our internal API,
	// and with it all supported npm versions at the time of writing.
	this._writeState = new Uint32Array(2);
	handle.init(windowBits, level, memLevel, strategy, this._writeState, processCallback, dictionary, opts?.rejectGarbageAfterEnd === true);

	ZlibBase.call(this, opts, mode, handle, zlibDefaultOpts);

	this._level = level;
	this._strategy = strategy;
	this._mode = mode;
}

Object.setPrototypeOf(Zlib.prototype, ZlibBase.prototype);
Object.setPrototypeOf(Zlib, ZlibBase);

// This callback is used by `.params()` to wait until a full flush happened
// before adjusting the parameters. In particular, the call to the native
// `params()` function should not happen while a write is currently in progress
// on the threadpool.
function paramsAfterFlushCallback(level, strategy, callback, err) {
	if (err || this.destroyed || !this._handle) {
		if (callback) {
			callback(err);
		}

		return;
	}

	this._handle.params(level, strategy);
	this._level = level;
	this._strategy = strategy;

	if (callback) {
		callback();
	}
}

Zlib.prototype.params = function params(level, strategy, callback) {
	checkRangesOrGetDefault(level, "level", Z_MIN_LEVEL, Z_MAX_LEVEL);
	checkRangesOrGetDefault(strategy, "strategy", Z_DEFAULT_STRATEGY, Z_FIXED);

	if (this._level !== level || this._strategy !== strategy) {
		this.flush(Z_SYNC_FLUSH, paramsAfterFlushCallback.bind(this, level, strategy, callback));
	} else {
		process.nextTick(callback);
	}
};

// generic zlib
// minimal 2-byte header
function Deflate(opts) {
	if (!(this instanceof Deflate)) {
		return deprecateInstantiation(Deflate, "DEP0184", opts);
	}

	Zlib.call(this, opts, DEFLATE);
}

Object.setPrototypeOf(Deflate.prototype, Zlib.prototype);
Object.setPrototypeOf(Deflate, Zlib);

function Inflate(opts) {
	if (!(this instanceof Inflate)) {
		return deprecateInstantiation(Inflate, "DEP0184", opts);
	}

	Zlib.call(this, opts, INFLATE);
}

Object.setPrototypeOf(Inflate.prototype, Zlib.prototype);
Object.setPrototypeOf(Inflate, Zlib);

function Gzip(opts) {
	if (!(this instanceof Gzip)) {
		return deprecateInstantiation(Gzip, "DEP0184", opts);
	}

	Zlib.call(this, opts, GZIP);
}

Object.setPrototypeOf(Gzip.prototype, Zlib.prototype);
Object.setPrototypeOf(Gzip, Zlib);

function Gunzip(opts) {
	if (!(this instanceof Gunzip)) {
		return deprecateInstantiation(Gunzip, "DEP0184", opts);
	}

	Zlib.call(this, opts, GUNZIP);
}

Object.setPrototypeOf(Gunzip.prototype, Zlib.prototype);
Object.setPrototypeOf(Gunzip, Zlib);

function DeflateRaw(opts) {
	if (opts && opts.windowBits === 8) {
		opts.windowBits = 9;
	}

	if (!(this instanceof DeflateRaw)) {
		return deprecateInstantiation(DeflateRaw, "DEP0184", opts);
	}

	Zlib.call(this, opts, DEFLATERAW);
}

Object.setPrototypeOf(DeflateRaw.prototype, Zlib.prototype);
Object.setPrototypeOf(DeflateRaw, Zlib);

function InflateRaw(opts) {
	if (!(this instanceof InflateRaw)) {
		return deprecateInstantiation(InflateRaw, "DEP0184", opts);
	}

	Zlib.call(this, opts, INFLATERAW);
}

Object.setPrototypeOf(InflateRaw.prototype, Zlib.prototype);
Object.setPrototypeOf(InflateRaw, Zlib);

function Unzip(opts) {
	if (!(this instanceof Unzip)) {
		return deprecateInstantiation(Unzip, "DEP0184", opts);
	}

	Zlib.call(this, opts, UNZIP);
}

Object.setPrototypeOf(Unzip.prototype, Zlib.prototype);
Object.setPrototypeOf(Unzip, Zlib);

function createConvenienceMethod(ctor, sync: true): (buffer, opts?) => any;
function createConvenienceMethod(ctor, sync: false): (buffer, opts?, callback?) => void;
function createConvenienceMethod(ctor, sync) {
	if (sync) {
		return function syncBufferWrapper(buffer, opts?) {
			return zlibBufferSync(new ctor(opts), buffer);
		};
	}

	return function asyncBufferWrapper(buffer, opts?, callback?) {
		if (typeof opts === "function") {
			callback = opts;
			opts = {};
		}

		zlibBuffer(new ctor(opts), buffer, callback);
	};
}

const kMaxBrotliParam = Math.max(...Object.entries(constants).map(([key, value]) => (key.startsWith("BROTLI_PARAM_")
	? value
	: 0)));
const brotliInitParamsArray = new Uint32Array(kMaxBrotliParam + 1);

const brotliDefaultOpts = {
	"flush": BROTLI_OPERATION_PROCESS,
	"finishFlush": BROTLI_OPERATION_FINISH,
	"fullFlush": BROTLI_OPERATION_FLUSH
};

function Brotli(opts, mode) {
	assert(mode === BROTLI_DECODE || mode === BROTLI_ENCODE);

	brotliInitParamsArray.fill(-1);

	if (opts?.params) {
		Object.keys(opts.params).forEach((origKey) => {
			const key = Number(origKey);

			if (Number.isNaN(key) || key < 0 || key > kMaxBrotliParam || (brotliInitParamsArray[key] | 0) !== -1) {
				throw new ErrBrotliInvalidParam(origKey);
			}

			const value = opts.params[origKey];

			if (typeof value !== "number" && typeof value !== "boolean") {
				throw new ErrInvalidArgType("options.params[key]", "number", opts.params[origKey]);
			}

			brotliInitParamsArray[key] = Number(value);
		});
	}

	let dictionary = opts?.dictionary;

	if (dictionary !== undefined && !isArrayBufferView(dictionary)) {
		if (isAnyArrayBuffer(dictionary)) {
			dictionary = Buffer.from(dictionary);
		} else {
			throw new ErrInvalidArgType("options.dictionary", [
				"Buffer",
				"TypedArray",
				"DataView",
				"ArrayBuffer"
			], dictionary);
		}
	}

	const handle = mode === BROTLI_DECODE
		? new binding.BrotliDecoder(mode)
		: new binding.BrotliEncoder(mode);

	this._writeState = new Uint32Array(2);
	handle.init(brotliInitParamsArray, this._writeState, processCallback, dictionary);

	ZlibBase.call(this, opts, mode, handle, brotliDefaultOpts);
}

Object.setPrototypeOf(Brotli.prototype, Zlib.prototype);
Object.setPrototypeOf(Brotli, Zlib);

function BrotliCompress(opts) {
	if (!(this instanceof BrotliCompress)) {
		return deprecateInstantiation(BrotliCompress, "DEP0184", opts);
	}

	Brotli.call(this, opts, BROTLI_ENCODE);
}

Object.setPrototypeOf(BrotliCompress.prototype, Brotli.prototype);
Object.setPrototypeOf(BrotliCompress, Brotli);

function BrotliDecompress(opts) {
	if (!(this instanceof BrotliDecompress)) {
		return deprecateInstantiation(BrotliDecompress, "DEP0184", opts);
	}

	Brotli.call(this, opts, BROTLI_DECODE);
}

Object.setPrototypeOf(BrotliDecompress.prototype, Brotli.prototype);
Object.setPrototypeOf(BrotliDecompress, Brotli);

const zstdDefaultOpts = {
	"flush": ZSTD_e_continue,
	"finishFlush": ZSTD_e_end,
	"fullFlush": ZSTD_e_flush
};

// (ZlibBase is a function, as Node writes it: this is its type as a class's base)
const ZlibBaseClass = ZlibBase as unknown as new (opts, mode, handle, defaults) => InstanceType<typeof Transform>;

class Zstd extends ZlibBaseClass {
	public _writeState;

	public constructor(opts, mode, initParamsArray, maxParam) {
		assert(mode === ZSTD_COMPRESS || mode === ZSTD_DECOMPRESS);

		initParamsArray.fill(-1);

		if (opts?.params) {
			Object.keys(opts.params).forEach((origKey) => {
				const key = Number(origKey);

				if (Number.isNaN(key) || key < 0 || key > maxParam || (initParamsArray[key] | 0) !== -1) {
					throw new ErrZstdInvalidParam(origKey);
				}

				const value = opts.params[origKey];

				if (typeof value !== "number" && typeof value !== "boolean") {
					throw new ErrInvalidArgType("options.params[key]", "number", opts.params[origKey]);
				}

				initParamsArray[key] = value;
			});
		}

		let dictionary = opts?.dictionary;

		if (dictionary !== undefined && !isArrayBufferView(dictionary)) {
			if (isAnyArrayBuffer(dictionary)) {
				dictionary = new Uint8Array(dictionary);
			} else {
				throw new ErrInvalidArgType("options.dictionary", [
					"Buffer",
					"TypedArray",
					"DataView",
					"ArrayBuffer"
				], dictionary);
			}
		}

		const handle = mode === ZSTD_COMPRESS
			? new binding.ZstdCompress()
			: new binding.ZstdDecompress();

		const pledgedSrcSize = opts?.pledgedSrcSize;

		const writeState = new Uint32Array(2);

		handle.init(initParamsArray, pledgedSrcSize, writeState, processCallback, dictionary, opts?.rejectGarbageAfterEnd === true);

		super(opts, mode, handle, zstdDefaultOpts);
		this._writeState = writeState;
	}
}

const kMaxZstdCParam = Math.max(...Object.keys(constants).map((key) => (key.startsWith("ZSTD_c_")
	? constants[key]
	: 0)));

const zstdInitCParamsArray = new Uint32Array(kMaxZstdCParam + 1);

class ZstdCompress extends Zstd {
	public constructor(opts) {
		super(opts, ZSTD_COMPRESS, zstdInitCParamsArray, kMaxZstdCParam);
	}
}

const kMaxZstdDParam = Math.max(...Object.keys(constants).map((key) => (key.startsWith("ZSTD_d_")
	? constants[key]
	: 0)));

const zstdInitDParamsArray = new Uint32Array(kMaxZstdDParam + 1);

class ZstdDecompress extends Zstd {
	public constructor(opts) {
		super(opts, ZSTD_DECOMPRESS, zstdInitDParamsArray, kMaxZstdDParam);
	}
}

function createProperty(ctor) {
	return assignFunctionName(`create${ctor.name}`, (options) => new ctor(options));
}

export function crc32(data, value = 0) {
	if (typeof data !== "string" && !isArrayBufferView(data)) {
		throw new ErrInvalidArgType("data", [
			"Buffer",
			"TypedArray",
			"DataView",
			"string"
		], data);
	}

	validateUint32(value, "value");

	// Coerce -0 to +0.
	value += 0;

	return binding.crc32(data, value);
}

// Legacy alias on the C++ wrapper object. This is not public API, so we may
// want to runtime-deprecate it at some point. There's no hurry, though.
Object.defineProperty(binding.Zlib.prototype, "jsref", {
	"get": function() {
		return this[owner_symbol];
	},
	"set": function(v) {
		this[owner_symbol] = v;
	}
});

export { BrotliCompress, BrotliDecompress, codes, constants, Deflate, DeflateRaw, Gunzip, Gzip, Inflate, InflateRaw, Unzip, ZstdCompress, ZstdDecompress };

// Convenience methods.
// compress/decompress a string or buffer in one step.
export const deflate = createConvenienceMethod(Deflate, false);
export const deflateSync = createConvenienceMethod(Deflate, true);
export const gzip = createConvenienceMethod(Gzip, false);
export const gzipSync = createConvenienceMethod(Gzip, true);
export const deflateRaw = createConvenienceMethod(DeflateRaw, false);
export const deflateRawSync = createConvenienceMethod(DeflateRaw, true);
export const unzip = createConvenienceMethod(Unzip, false);
export const unzipSync = createConvenienceMethod(Unzip, true);
export const inflate = createConvenienceMethod(Inflate, false);
export const inflateSync = createConvenienceMethod(Inflate, true);
export const gunzip = createConvenienceMethod(Gunzip, false);
export const gunzipSync = createConvenienceMethod(Gunzip, true);
export const inflateRaw = createConvenienceMethod(InflateRaw, false);
export const inflateRawSync = createConvenienceMethod(InflateRaw, true);
export const brotliCompress = createConvenienceMethod(BrotliCompress, false);
export const brotliCompressSync = createConvenienceMethod(BrotliCompress, true);
export const brotliDecompress = createConvenienceMethod(BrotliDecompress, false);
export const brotliDecompressSync = createConvenienceMethod(BrotliDecompress, true);
export const zstdCompress = createConvenienceMethod(ZstdCompress, false);
export const zstdCompressSync = createConvenienceMethod(ZstdCompress, true);
export const zstdDecompress = createConvenienceMethod(ZstdDecompress, false);
export const zstdDecompressSync = createConvenienceMethod(ZstdDecompress, true);

export const createDeflate = createProperty(Deflate);
export const createInflate = createProperty(Inflate);
export const createDeflateRaw = createProperty(DeflateRaw);
export const createInflateRaw = createProperty(InflateRaw);
export const createGzip = createProperty(Gzip);
export const createGunzip = createProperty(Gunzip);
export const createUnzip = createProperty(Unzip);
export const createBrotliCompress = createProperty(BrotliCompress);
export const createBrotliDecompress = createProperty(BrotliDecompress);
export const createZstdCompress = createProperty(ZstdCompress);
export const createZstdDecompress = createProperty(ZstdDecompress);

const zlib = {
	"crc32": crc32,
	"Deflate": Deflate,
	"Inflate": Inflate,
	"Gzip": Gzip,
	"Gunzip": Gunzip,
	"DeflateRaw": DeflateRaw,
	"InflateRaw": InflateRaw,
	"Unzip": Unzip,
	"BrotliCompress": BrotliCompress,
	"BrotliDecompress": BrotliDecompress,
	"ZstdCompress": ZstdCompress,
	"ZstdDecompress": ZstdDecompress,
	"deflate": deflate,
	"deflateSync": deflateSync,
	"gzip": gzip,
	"gzipSync": gzipSync,
	"deflateRaw": deflateRaw,
	"deflateRawSync": deflateRawSync,
	"unzip": unzip,
	"unzipSync": unzipSync,
	"inflate": inflate,
	"inflateSync": inflateSync,
	"gunzip": gunzip,
	"gunzipSync": gunzipSync,
	"inflateRaw": inflateRaw,
	"inflateRawSync": inflateRawSync,
	"brotliCompress": brotliCompress,
	"brotliCompressSync": brotliCompressSync,
	"brotliDecompress": brotliDecompress,
	"brotliDecompressSync": brotliDecompressSync,
	"zstdCompress": zstdCompress,
	"zstdCompressSync": zstdCompressSync,
	"zstdDecompress": zstdDecompress,
	"zstdDecompressSync": zstdDecompressSync,
	"createDeflate": createDeflate,
	"createInflate": createInflate,
	"createDeflateRaw": createDeflateRaw,
	"createInflateRaw": createInflateRaw,
	"createGzip": createGzip,
	"createGunzip": createGunzip,
	"createUnzip": createUnzip,
	"createBrotliCompress": createBrotliCompress,
	"createBrotliDecompress": createBrotliDecompress,
	"createZstdCompress": createZstdCompress,
	"createZstdDecompress": createZstdDecompress,
	"constants": constants,
	"codes": codes
};

// These should be considered deprecated
// expose all the zlib constants
for (const [key, value] of Object.entries(constants)) {
	if (key.startsWith("BROTLI")) {
		continue;
	}

	Object.defineProperty(zlib, key, {
		"enumerable": false,
		"value": value,
		"writable": false
	});
}

export default zlib;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle, in node:process's import cycle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const node = (await import("node:zlib")).default;
		const port = zlib;

		function outcome(call) {
			try {
				return {
					"value": call()
				};
			} catch (error) {
				return {
					"error": [
						error.name,
						error.code,
						error.errno,
						error.message
					]
				};
			}
		}

		async function settled(call): Promise<{ "value"?: Buffer; "error"?: unknown[] }> {
			return new Promise((resolve) => {
				call((error, value) => {
					resolve(error
						? {
								"error": [
									error.name,
									error.code,
									error.errno,
									error.message
								]
							}
						: { "value": value });
				});
			});
		}

		// (enough to take several of Node's 16 KB chunks, and to repeat itself, as text does)
		const text = Array.from({ "length": 6000 }, (_, index) => `line ${String(index)}: ${"abcdefghij".repeat(index % 7)}\n`).join("");
		const noise = Buffer.from(Array.from({ "length": 70000 }, (_, index) => (index * 7919 + (index >> 3)) % 251));
		const inputs = [
			Buffer.alloc(0),
			Buffer.from("hello"),
			Buffer.from(text),
			noise
		];

		const pairs = [
			["deflateSync", "inflateSync"],
			["gzipSync", "gunzipSync"],
			["deflateRawSync", "inflateRawSync"],
			["deflateSync", "unzipSync"],
			["gzipSync", "unzipSync"]
		];

		// (what each compresses, the other decompresses: the bytes themselves differ, as Node's zlib is Chromium's)
		for (const input of inputs) {
			for (const [compress, decompress] of pairs) {
				assert.deepEqual(node[decompress](port[compress](input)), input, `${compress} then Node's ${decompress}`);
				assert.deepEqual(port[decompress](node[compress](input)), input, `Node's ${compress} then ${decompress}`);
			}

			for (const level of [0, 1, 9]) {
				assert.deepEqual(node.inflateSync(port.deflateSync(input, { "level": level })), input, "the text back");
			}

			assert.deepEqual(port.inflateSync(port.deflateSync(input, { "chunkSize": 64 })), input, "the text back");
		}

		assert.deepEqual(await settled((callback) => port.gzip(text, callback)).then(({ value }) => node.gunzipSync(value).toString()), text, "the text back");
		assert.deepEqual(await settled((callback) => port.gunzip(node.gzipSync(text), callback)).then(({ value }) => String(value)), text, "the text back");
		assert.deepEqual(await settled((callback) => port.deflateRaw(noise, { "level": 1 }, callback)).then(({ value }) => node.inflateRawSync(value as Buffer)), noise, "the text back");

		// (a stream, written in pieces, read as it goes)
		{
			const gzip = port.createGzip();
			const chunks = [];

			gzip.on("data", (chunk) => {
				chunks.push(chunk);
			});

			const ended = new Promise((resolve) => {
				gzip.on("end", resolve);
			});

			for (let start = 0; start < text.length; start += 1000) {
				gzip.write(text.slice(start, start + 1000));
			}

			gzip.end();
			await ended;
			assert.equal(node.gunzipSync(Buffer.concat(chunks)).toString(), text, "the text back");
			assert.equal(gzip.bytesWritten, Buffer.byteLength(text));
		}

		{
			const gunzip = port.createGunzip();
			const compressed = node.gzipSync(text);
			const chunks = [];

			gunzip.on("data", (chunk) => {
				chunks.push(chunk);
			});

			const ended = new Promise((resolve) => {
				gunzip.on("end", resolve);
			});

			for (let start = 0; start < compressed.length; start += 333) {
				gunzip.write(compressed.subarray(start, start + 333));
			}

			gunzip.end();
			await ended;
			assert.equal(Buffer.concat(chunks).toString(), text, "the text back");
		}

		// (a flush makes what's written so far readable before the end)
		{
			const deflate = port.createDeflate();
			const chunks = [];

			deflate.on("data", (chunk) => {
				chunks.push(chunk);
			});

			deflate.write("flushed so far");
			await new Promise((resolve) => {
				deflate.flush(port.constants.Z_SYNC_FLUSH, resolve);
			});
			assert.equal(node.inflateSync(Buffer.concat(chunks), { "finishFlush": node.constants.Z_SYNC_FLUSH }).toString(), "flushed so far");
			deflate.end();
		}

		// (gzip members one after another are one stream, and zeros after the end are padding)
		{
			const members = Buffer.concat([
				node.gzipSync("one "),
				port.gzipSync("two "),
				node.gzipSync("three"),
				Buffer.alloc(8)
			]);

			assert.equal(port.gunzipSync(members).toString(), "one two three", "the text back");
			assert.equal(port.unzipSync(members).toString(), "one two three", "the text back");
		}

		const dictionary = Buffer.from("line abcdefghij");

		assert.equal(node.inflateSync(port.deflateSync("line abcdefghijabcdefghij", { "dictionary": dictionary }), { "dictionary": dictionary }).toString(), "line abcdefghijabcdefghij");
		assert.equal(port.inflateSync(node.deflateSync("line abcdefghijabcdefghij", { "dictionary": dictionary }), { "dictionary": dictionary }).toString(), "line abcdefghijabcdefghij");
		assert.equal(port.inflateRawSync(node.deflateRawSync("line abcdefghij", { "dictionary": dictionary }), { "dictionary": dictionary }).toString(), "line abcdefghij");

		assert.equal(port.inflateSync(port.deflateSync(text), { "info": true }).buffer.toString(), text, "the text back");

		const compressed = node.deflateSync(text);
		const zipped = node.gzipSync(text);

		// (what goes wrong goes wrong as Node's does: the same error, code, errno and message)
		for (const call of [
			(implementation) => implementation.inflateSync(Buffer.from("not deflated at all")),
			(implementation) => implementation.gunzipSync(compressed),
			(implementation) => implementation.inflateSync(compressed.subarray(0, 100)),
			(implementation) => implementation.gunzipSync(zipped.subarray(0, zipped.length - 3)),
			(implementation) => implementation.inflateSync(node.deflateSync("x", { "dictionary": dictionary })),
			(implementation) => implementation.inflateSync(node.deflateSync("x", { "dictionary": dictionary }), {
				"dictionary": Buffer.from("other")
			}),
			(implementation) => implementation.inflateSync(compressed, { "maxOutputLength": 100 }),
			(implementation) => implementation.gunzipSync(Buffer.concat([
				zipped,
				Buffer.from("junk")
			]), { "rejectGarbageAfterEnd": true }),
			(implementation) => implementation.deflateSync(42),
			(implementation) => implementation.deflateSync("x", { "level": 99 }),
			(implementation) => implementation.deflateSync("x", { "windowBits": Infinity }),
			(implementation) => implementation.deflateSync("x", { "dictionary": "words" }),
			(implementation) => implementation.gzipSync("x", { "windowBits": 8 }),
			(implementation) => implementation.createDeflate({ "chunkSize": 10 }),
			(implementation) => implementation.crc32(42),
			(implementation) => implementation.crc32("x", -1)
		]) {
			assert.deepEqual(outcome(() => call(port)), outcome(() => call(node)), call.toString());
		}

		for (const call of [
			(implementation, callback) => implementation.inflate(Buffer.from("not deflated at all"), callback),
			(implementation, callback) => implementation.gunzip(zipped.subarray(0, 40), callback),
			(implementation, callback) => implementation.unzip(Buffer.from([0x1F]), callback),
			(implementation, callback) => implementation.inflate(compressed, { "maxOutputLength": 100 }, callback)
		]) {
			assert.deepEqual(await settled((callback) => call(port, callback)), await settled((callback) => call(node, callback)), call.toString());
		}

		for (const data of [
			"",
			"hello",
			text,
			noise,
			new Uint16Array([1, 2, 3])
		]) {
			assert.equal(port.crc32(data), node.crc32(data));
			assert.equal(port.crc32(data, 12345), node.crc32(data, 12345));
		}

		assert.deepEqual({ ...port.constants }, { ...node.constants });
		assert.deepEqual({ ...port.codes }, { ...Reflect.get(node, "codes") });
		assert.equal(Reflect.get(port, "Z_BEST_COMPRESSION"), Reflect.get(node, "Z_BEST_COMPRESSION"));
		assert.deepEqual(Object.keys(port).sort(), Object.keys(node).sort());
	})();
}
