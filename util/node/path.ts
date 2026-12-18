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

/* eslint-disable no-plusplus, no-multi-assign, ts/prefer-for-of -- Node's own code, kept as Node writes it, so the port can be read against Node's */

// SOURCE: https://github.com/nodejs/node/blob/v24.23.0/lib/path.js

import { isEntry, validateObject, validateString } from "./internal";

const CHAR_DOT = 46;
const CHAR_FORWARD_SLASH = 47;

const process = Reflect.get(globalThis, "process") as NodeJS.Process | undefined;
const isWindows = process?.platform === "win32";

function isPosixPathSeparator(code) {
	return code === CHAR_FORWARD_SLASH;
}

function normalizeString(path, allowAboveRoot, separator, isPathSeparator) {
	let res = "";
	let lastSegmentLength = 0;
	let lastSlash = -1;
	let dots = 0;
	let code = 0;

	for (let i = 0; i <= path.length; ++i) {
		if (i < path.length) { code = path.charCodeAt(i); } else if (isPathSeparator(code)) { break; } else { code = CHAR_FORWARD_SLASH; }

		if (isPathSeparator(code)) {
			if (lastSlash === i - 1 || dots === 1) {
        // NOOP
			} else if (dots === 2) {
				if (res.length < 2 || lastSegmentLength !== 2
					|| res.charCodeAt(res.length - 1) !== CHAR_DOT
					|| res.charCodeAt(res.length - 2) !== CHAR_DOT) {
					if (res.length > 2) {
						const lastSlashIndex = res.length - lastSegmentLength - 1;

						if (lastSlashIndex === -1) {
							res = "";
							lastSegmentLength = 0;
						} else {
							res = res.slice(0, lastSlashIndex);
							lastSegmentLength =
								res.length - 1 - res.lastIndexOf(separator);
						}

						lastSlash = i;
						dots = 0;
						continue;
					} else if (res.length !== 0) {
						res = "";
						lastSegmentLength = 0;
						lastSlash = i;
						dots = 0;
						continue;
					}
				}

				if (allowAboveRoot) {
					res += res.length > 0
						? `${separator}..`
						: "..";
					lastSegmentLength = 2;
				}
			} else {
				if (res.length > 0) { res += `${separator}${path.slice(lastSlash + 1, i)}`; } else { res = path.slice(lastSlash + 1, i); }

				lastSegmentLength = i - lastSlash - 1;
			}

			lastSlash = i;
			dots = 0;
		} else if (code === CHAR_DOT && dots !== -1) {
			++dots;
		} else {
			dots = -1;
		}
	}

	return res;
}

function formatExt(ext) {
	return ext
		? `${ext[0] === "."
			? ""
			: "."}${ext}`
		: "";
}

function _format(sep, pathObject) {
	validateObject(pathObject, "pathObject");
	const dir = pathObject.dir || pathObject.root;
	const base = pathObject.base
		|| `${pathObject.name || ""}${formatExt(pathObject.ext)}`;

	if (!dir) {
		return base;
	}

	return dir === pathObject.root
		? `${dir}${base}`
		: `${dir}${sep}${base}`;
}

// (a program in a browser runs in /, unless its process says otherwise)
const posixCwd = (() => {
	if (isWindows) {
    // Converts Windows' backslash path separators to POSIX forward slashes
    // and truncates any drive indicator
		const regexp = /\\/g;

		return () => {
			const cwd = (process.cwd()).replace(regexp, "/");

			return cwd.slice(cwd.indexOf("/"));
		};
	}

  // We're already on POSIX, no need for any transformations
	return () => process?.cwd?.() ?? "/";
})();

const posix = {
	"resolve": function(...args) {
		if (args.length === 0 || (args.length === 1 && (args[0] === "" || args[0] === "."))) {
			const cwd = posixCwd();

			if (cwd.charCodeAt(0) === CHAR_FORWARD_SLASH) {
				return cwd;
			}
		}

		let resolvedPath = "";
		let resolvedAbsolute = false;

		for (let i = args.length - 1; i >= 0 && !resolvedAbsolute; i--) {
			const path = args[i];

			validateString(path, `paths[${i}]`);

      // Skip empty entries
			if (path.length === 0) {
				continue;
			}

			resolvedPath = `${path}/${resolvedPath}`;
			resolvedAbsolute = path[0] === "/";
		}

		if (!resolvedAbsolute) {
			const cwd = posixCwd();

			resolvedPath = `${cwd}/${resolvedPath}`;
			resolvedAbsolute =
				cwd.charCodeAt(0) === CHAR_FORWARD_SLASH;
		}

    // At this point the path should be resolved to a full absolute path, but
    // handle relative paths to be safe (might happen when process.cwd() fails)

    // Normalize the path
		resolvedPath = normalizeString(resolvedPath, !resolvedAbsolute, "/", isPosixPathSeparator);

		if (resolvedAbsolute) {
			return `/${resolvedPath}`;
		}

		return resolvedPath.length > 0
			? resolvedPath
			: ".";
	},

	"normalize": function(path) {
		validateString(path, "path");

		if (path.length === 0) { return "."; }

		const isAbsolute = path[0] === "/";
		const trailingSeparator = path[path.length - 1] === "/";

    // Normalize the path
		path = normalizeString(path, !isAbsolute, "/", isPosixPathSeparator);

		if (path.length === 0) {
			if (isAbsolute) { return "/"; }

			return trailingSeparator ? "./" : ".";
		}

		if (trailingSeparator) { path += "/"; }

		return isAbsolute
			? `/${path}`
			: path;
	},

	"isAbsolute": function(path) {
		validateString(path, "path");

		return path.length > 0
			&& path.charCodeAt(0) === CHAR_FORWARD_SLASH;
	},

	"join": function(...args) {
		if (args.length === 0) { return "."; }

		const path = [];

		for (let i = 0; i < args.length; ++i) {
			const arg = args[i];

			validateString(arg, "path");
			if (arg.length > 0) {
				path.push(arg);
			}
		}

		if (path.length === 0) { return "."; }

		return posix.normalize(path.join("/"));
	},

	"relative": function(from, to) {
		validateString(from, "from");
		validateString(to, "to");

		if (from === to) { return ""; }

    // Trim leading forward slashes.
		from = posix.resolve(from);
		to = posix.resolve(to);

		if (from === to) { return ""; }

		const fromStart = 1;
		const fromEnd = from.length;
		const fromLen = fromEnd - fromStart;
		const toStart = 1;
		const toLen = to.length - toStart;

    // Compare paths to find the longest common path from root
		const length = (fromLen < toLen
			? fromLen
			: toLen);
		let lastCommonSep = -1;
		let i = 0;

		for (; i < length; i++) {
			const fromCode = from.charCodeAt(fromStart + i);

			if (fromCode !== to.charCodeAt(toStart + i)) { break; } else if (fromCode === CHAR_FORWARD_SLASH) { lastCommonSep = i; }
		}

		if (i === length) {
			if (toLen > length) {
				if (to.charCodeAt(toStart + i) === CHAR_FORWARD_SLASH) {
          // We get here if `from` is the exact base path for `to`.
          // For example: from='/foo/bar'; to='/foo/bar/baz'
					return to.slice(toStart + i + 1);
				}

				if (i === 0) {
          // We get here if `from` is the root
          // For example: from='/'; to='/foo'
					return to.slice(toStart + i);
				}
			} else if (fromLen > length) {
				if (from.charCodeAt(fromStart + i)
					=== CHAR_FORWARD_SLASH) {
          // We get here if `to` is the exact base path for `from`.
          // For example: from='/foo/bar/baz'; to='/foo/bar'
					lastCommonSep = i;
				} else if (i === 0) {
          // We get here if `to` is the root.
          // For example: from='/foo/bar'; to='/'
					lastCommonSep = 0;
				}
			}
		}

		let out = "";

    // Generate the relative path based on the path difference between `to`
    // and `from`.
		for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
			if (i === fromEnd
				|| from.charCodeAt(i) === CHAR_FORWARD_SLASH) {
				out += out.length === 0
					? ".."
					: "/..";
			}
		}

    // Lastly, append the rest of the destination (`to`) path that comes after
    // the common path parts.
		return `${out}${to.slice(toStart + lastCommonSep)}`;
	},

	"toNamespacedPath": function(path) {
    // Non-op on posix systems
		return path;
	},

	"dirname": function(path) {
		validateString(path, "path");
		if (path.length === 0) { return "."; }
		const hasRoot = path.charCodeAt(0) === CHAR_FORWARD_SLASH;
		let end = -1;
		let matchedSlash = true;

		for (let i = path.length - 1; i >= 1; --i) {
			if (path.charCodeAt(i) === CHAR_FORWARD_SLASH) {
				if (!matchedSlash) {
					end = i;
					break;
				}
			} else {
        // We saw the first non-path separator
				matchedSlash = false;
			}
		}

		if (end === -1) { return hasRoot ? "/" : "."; }
		if (hasRoot && end === 1) { return "//"; }

		return path.slice(0, end);
	},

	"basename": function(path, suffix) {
		if (suffix !== undefined) { validateString(suffix, "suffix"); }
		validateString(path, "path");

		let start = 0;
		let end = -1;
		let matchedSlash = true;

		if (suffix !== undefined && suffix.length > 0 && suffix.length <= path.length) {
			if (suffix === path) { return ""; }
			let extIdx = suffix.length - 1;
			let firstNonSlashEnd = -1;

			for (let i = path.length - 1; i >= 0; --i) {
				const code = path.charCodeAt(i);

				if (code === CHAR_FORWARD_SLASH) {
          // If we reached a path separator that was not part of a set of path
          // separators at the end of the string, stop now
					if (!matchedSlash) {
						start = i + 1;
						break;
					}
				} else {
					if (firstNonSlashEnd === -1) {
            // We saw the first non-path separator, remember this index in case
            // we need it if the extension ends up not matching
						matchedSlash = false;
						firstNonSlashEnd = i + 1;
					}

					if (extIdx >= 0) {
            // Try to match the explicit extension
						if (code === suffix.charCodeAt(extIdx)) {
							if (--extIdx === -1) {
                // We matched the extension, so mark this as the end of our path
                // component
								end = i;
							}
						} else {
              // Extension does not match, so our result is the entire path
              // component
							extIdx = -1;
							end = firstNonSlashEnd;
						}
					}
				}
			}

			if (start === end) { end = firstNonSlashEnd; } else if (end === -1) { end = path.length; }

			return path.slice(start, end);
		}

		for (let i = path.length - 1; i >= 0; --i) {
			if (path.charCodeAt(i) === CHAR_FORWARD_SLASH) {
        // If we reached a path separator that was not part of a set of path
        // separators at the end of the string, stop now
				if (!matchedSlash) {
					start = i + 1;
					break;
				}
			} else if (end === -1) {
        // We saw the first non-path separator, mark this as the end of our
        // path component
				matchedSlash = false;
				end = i + 1;
			}
		}

		if (end === -1) { return ""; }

		return path.slice(start, end);
	},

	"extname": function(path) {
		validateString(path, "path");
		let startDot = -1;
		let startPart = 0;
		let end = -1;
		let matchedSlash = true;
    // Track the state of characters (if any) we see before our first dot and
    // after any path separator we find
		let preDotState = 0;

		for (let i = path.length - 1; i >= 0; --i) {
			const char = path[i];

			if (char === "/") {
        // If we reached a path separator that was not part of a set of path
        // separators at the end of the string, stop now
				if (!matchedSlash) {
					startPart = i + 1;
					break;
				}

				continue;
			}

			if (end === -1) {
        // We saw the first non-path separator, mark this as the end of our
        // extension
				matchedSlash = false;
				end = i + 1;
			}

			if (char === ".") {
        // If this is our first dot, mark it as the start of our extension
				if (startDot === -1) { startDot = i; } else if (preDotState !== 1) { preDotState = 1; }
			} else if (startDot !== -1) {
        // We saw a non-dot and non-path separator before our dot, so we should
        // have a good chance at having a non-empty extension
				preDotState = -1;
			}
		}

		if (startDot === -1
			|| end === -1
        // We saw a non-dot character immediately before the dot
			|| preDotState === 0
        // The (right-most) trimmed path component is exactly '..'
			|| (preDotState === 1
				&& startDot === end - 1
				&& startDot === startPart + 1)) {
			return "";
		}

		return path.slice(startDot, end);
	},

	"format": _format.bind(null, "/"),

	"parse": function(path) {
		validateString(path, "path");

		const ret = {
			"root": "",
			"dir": "",
			"base": "",
			"ext": "",
			"name": ""
		};

		if (path.length === 0) { return ret; }
		const isAbsolute =
			path.charCodeAt(0) === CHAR_FORWARD_SLASH;
		let start;

		if (isAbsolute) {
			ret.root = "/";
			start = 1;
		} else {
			start = 0;
		}

		let startDot = -1;
		let startPart = 0;
		let end = -1;
		let matchedSlash = true;
		let i = path.length - 1;

    // Track the state of characters (if any) we see before our first dot and
    // after any path separator we find
		let preDotState = 0;

    // Get non-dir info
		for (; i >= start; --i) {
			const char = path[i];

			if (char === "/") {
        // If we reached a path separator that was not part of a set of path
        // separators at the end of the string, stop now
				if (!matchedSlash) {
					startPart = i + 1;
					break;
				}

				continue;
			}

			if (end === -1) {
        // We saw the first non-path separator, mark this as the end of our
        // extension
				matchedSlash = false;
				end = i + 1;
			}

			if (char === ".") {
        // If this is our first dot, mark it as the start of our extension
				if (startDot === -1) { startDot = i; } else if (preDotState !== 1) { preDotState = 1; }
			} else if (startDot !== -1) {
        // We saw a non-dot and non-path separator before our dot, so we should
        // have a good chance at having a non-empty extension
				preDotState = -1;
			}
		}

		if (end !== -1) {
			const start = startPart === 0 && isAbsolute
				? 1
				: startPart;

			if (startDot === -1
          // We saw a non-dot character immediately before the dot
				|| preDotState === 0
          // The (right-most) trimmed path component is exactly '..'
				|| (preDotState === 1
					&& startDot === end - 1
					&& startDot === startPart + 1)) {
				ret.base = ret.name = path.slice(start, end);
			} else {
				ret.name = path.slice(start, startDot);
				ret.base = path.slice(start, end);
				ret.ext = path.slice(startDot, end);
			}
		}

		if (startPart > 0) { ret.dir = path.slice(0, startPart - 1); } else if (isAbsolute) { ret.dir = "/"; }

		return ret;
	},

	"matchesGlob": function(path, pattern) {
		throw new Error("Not yet implemented.");
	},

	"sep": "/",
	"delimiter": ":",
	"win32": null,
	"posix": null
};

// (the browser's platform is POSIX: a Windows path is asked for, never assumed)
const win32 = {
	"resolve": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"normalize": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"isAbsolute": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"join": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"relative": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"toNamespacedPath": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"dirname": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"basename": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"extname": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"format": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"parse": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"matchesGlob": function(...args) {
		throw new Error("Not yet implemented.");
	},
	"sep": "\\",
	"delimiter": ";",
	"win32": null,
	"posix": null
};

posix.win32 = win32.win32 = win32;
posix.posix = win32.posix = posix;

// (Node's legacy internal API, docs-only deprecated: DEP0080)
Object.assign(win32, { "_makeLong": win32.toNamespacedPath });
Object.assign(posix, { "_makeLong": posix.toNamespacedPath });

export const { resolve, normalize, isAbsolute, join, relative, toNamespacedPath, dirname, basename, extname, format, parse, matchesGlob, sep, delimiter } = posix;

export { posix, win32 };

export default posix;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle, in node:process's import cycle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const path = await import("node:path");
		const node = path.posix;

		function outcome(call) {
			try {
				return {
					"value": call()
				};
			} catch (error) {
				return {
					"error": [error.name, error.code, error.message]
				};
			}
		}

		function alike(call) {
			assert.deepEqual(outcome(() => call(posix)), outcome(() => call(node)));
		}

		// (what pathe answers differently: backslashes, a drive letter and a leading //, among the ordinary)
		const paths = [
			"",
			".",
			"..",
			"/",
			"//",
			"///a",
			"//a/b",
			"/a/b/c",
			"a/b/c/",
			"a//b/../c/./d",
			"../../a",
			"/../a",
			"C:\\a",
			"C:/x",
			"\\\\server\\share",
			"a\\b/c",
			"/a/b.c.d",
			".bashrc",
			"a.",
			"/a/.b",
			"a/b/..",
			"~/x",
			"/a/b/c/"
		];

		for (const path of paths) {
			alike((implementation) => [
				implementation.normalize(path),
				implementation.isAbsolute(path),
				implementation.dirname(path),
				implementation.basename(path),
				implementation.basename(path, ".d"),
				implementation.basename(path, "c"),
				implementation.extname(path),
				implementation.parse(path),
				implementation.toNamespacedPath(path),
				implementation.resolve("/root", path),
				implementation.resolve(path),
				implementation.join("a", path, "b"),
				implementation.relative("/a/b", path),
				implementation.relative(path, "/a/b/x")
			]);
		}

		alike((implementation) => implementation.join("C:\\a", "b"));
		alike((implementation) => implementation.join());
		alike((implementation) => implementation.format({ "root": "/", "dir": "/home/user", "base": "file.txt" }));
		alike((implementation) => implementation.format({ "name": "file", "ext": "txt" }));
		alike((implementation) => implementation.format({ "root": "/", "name": "file", "ext": ".txt" }));
		alike((implementation) => implementation.format(null));
		alike((implementation) => implementation.join("a", 5));
		alike((implementation) => [implementation.sep, implementation.delimiter, implementation.posix === implementation]);
	})();
}
