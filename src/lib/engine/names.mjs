/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/names.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Names (CLDMV/digby#13, section 6.1): folding, suffix walking and wire length. The codec's presentation form is pure
 * ASCII, everything else being `\DDD`, so on such a name `toLowerCase` folds exactly A-Z (RFC 4343). A dot separates labels only when it
 * isn't escaped: `\DDD` is four characters and `\x` two. These are written here rather than called on the codec, because a leaf call costs
 * more than the work.
 */

/**
 * Fold a name for comparison. The names given are the codec's pure-ASCII presentation form, on which this changes A-Z and nothing else.
 * @param {string} name
 * @returns {string}
 */
export function fold(name) {
	return name.toLowerCase();
}

/**
 * Whether a question of this type follows no chain of names: CNAME (5) and ANY (255) are about the records at the name itself.
 * @param {number} type
 * @returns {boolean}
 */
export const followsNone = (type) => type === 5 || type === 255;

/**
 * Walk a presentation name, one label at a time.
 * @param {string} name
 * @returns {{ starts: number[], octets: number }} each label's start offset and the octets the labels hold
 */
function scan(name) {
	const starts = [];
	let octets = 0;
	let label = 0;
	let absolute = false;
	let i = 0;
	if (name.length > 0) starts.push(0);
	while (i < name.length) {
		const c = name[i];
		absolute = false;
		if (c === "\\") {
			i += /^[0-9]{3}/.test(name.slice(i + 1, i + 4)) ? 4 : 2;
			label++;
		} else if (c === ".") {
			absolute = true;
			octets += label + 1;
			label = 0;
			i++;
			if (i < name.length) starts.push(i);
		} else {
			label++;
			i++;
		}
	}
	if (!absolute && name.length > 0) octets += label + 1;
	return { starts: name === "." ? [] : starts, octets: octets + 1 };
}

/**
 * The start offset of every label: `"a.b.example."` gives `[0, 2, 4]`. The root, `"."`, has none, and the root is never yielded.
 * @param {string} name
 * @returns {number[]}
 */
export function suffixes(name) {
	return scan(name).starts;
}

/**
 * The length of the name on the wire, an escape being one octet: `"www.example.com."` is 17, `"."` is 1.
 * @param {string} name
 * @returns {number}
 */
export function wireLength(name) {
	return name === "." ? 1 : scan(name).octets;
}

/**
 * The number of labels: `"."` has none.
 * @param {string} name
 * @returns {number}
 */
export function labels(name) {
	return scan(name).starts.length;
}

/**
 * The codec's own folded form: every label is one or more of a printable character that stands for itself (not a capital, a space or
 * one of `. \ " ( ) ; @ $`), a `\` before one of those eight, or `\DDD` for 000 to 032 and 127 to 255, and ends in a dot.
 */
const CANONICAL = /^(?:(?:[!#%&'*+,\-/0-9:<=>?[\]^_`a-z{|}~]|\\[.\\"();@$]|\\(?:0[0-2][0-9]|03[0-2]|12[7-9]|1[3-9][0-9]|2[0-4][0-9]|25[0-5]))+\.)+$/;

/**
 * Whether `name` is exactly the form the codec decodes a name to, and so one the engine may key on: folded, absolute, no empty label,
 * and nothing written in a way the codec would write otherwise (`my home.` is not, `my\032home.` is). The root counts.
 * @param {unknown} name
 * @returns {boolean}
 */
export function isFolded(name) {
	return typeof name === "string" && (name === "." || CANONICAL.test(name));
}
