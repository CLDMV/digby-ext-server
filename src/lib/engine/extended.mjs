/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/extended.mjs
 *	@Date: 2026-12-24T08:00:00-08:00 (1798128000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T08:00:00-08:00 (1798128000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The extended error codes the engine sends (RFC 8914) and their texts, in one table (CLDMV/digby#13, section 5). The
 * engine reads the text here when it makes the OPT record; `answer.mjs` and `zone.mjs` take theirs from here too. `miss.mjs` gives
 * codes only.
 */

/** Code to text. */
export const EXTENDED_TEXT = Object.freeze({
	3: "Stale Answer",
	6: "DNSSEC Bogus",
	14: "Not Ready",
	19: "Stale NXDOMAIN Answer",
	22: "No Reachable Authority",
	23: "Network Error"
});

/**
 * The text of a code.
 * @param {number} code
 * @returns {string|null} null for a code that is not in the table
 */
export function extendedText(code) {
	return Object.hasOwn(EXTENDED_TEXT, code) ? EXTENDED_TEXT[code] : null;
}

/**
 * An extended error as a result carries it, a new object each time.
 * @param {number} code - a code of the table
 * @returns {{ code: number, text: string }}
 */
export function extended(code) {
	return { code, text: EXTENDED_TEXT[code] };
}
