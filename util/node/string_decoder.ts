// Node's own decoder, from before it moved into C++, the Node.js organization's copy. Its entry is imported by its file,
// since `string_decoder` is Node's own under Node and this module in a bundle.
import decoder from "string_decoder/lib/string_decoder.js";

export const { StringDecoder } = decoder;

export default decoder;
