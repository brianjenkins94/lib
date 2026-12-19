// Node's own assert, npm's port of it: a failure says what differs, and Maps compare by what they hold. Its entry is
// imported by its file, since `assert` is Node's own under Node and this module in a bundle.
import assert from "assert/build/assert.js";

export const { AssertionError, deepEqual, deepStrictEqual, doesNotMatch, doesNotReject, doesNotThrow, equal, fail, ifError, match, notDeepEqual, notDeepStrictEqual, notEqual, notStrictEqual, ok, rejects, strict, strictEqual, throws } = assert;

export default assert;
