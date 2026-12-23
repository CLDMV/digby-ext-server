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
 * Walk a presentation name, one label at a time.
 * @param {string} name
 * @returns {{ starts: number[], octets: number, absolute: boolean, empty: boolean }} each label's start offset, the octets the labels hold, whether the last character is an unescaped dot and whether any label is empty
 */
function scan(name) {
	const starts = [];
	let octets = 0;
	let label = 0;
	let absolute = false;
	let empty = false;
	let i = 0;
	if (name.length > 0) starts.push(0);
	while (i < name.length) {
		const c = name[i];
		absolute = false;
		if (c === "\\") {
			i += /^[0-9]{3}/.test(name.slice(i + 1, i + 4)) ? 4 : 2;
			label++;
		} else if (c === ".") {
			if (label === 0 && name !== ".") empty = true;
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
	return { starts: name === "." ? [] : starts, octets: octets + 1, absolute, empty };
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
 * Whether `name` ends in an unescaped dot (the root counts).
 * @param {string} name
 * @returns {boolean}
 */
export function isAbsolute(name) {
	return name === "." || scan(name).absolute;
}

/**
 * Whether `name` is a name the engine may key on: folded, pure ASCII (the codec's presentation form), absolute and without an empty
 * label. The root counts.
 * @param {unknown} name
 * @returns {boolean}
 */
export function isFolded(name) {
	if (typeof name !== "string" || name !== fold(name) || !/^[\x00-\x7f]*$/.test(name)) return false;
	if (name === ".") return true;
	const found = scan(name);
	return found.absolute && !found.empty;
}
