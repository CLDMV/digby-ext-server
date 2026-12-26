/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/finding-cases.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Every finding the server can give, by the input that gives it, for the rows that hold all of them to a rule.
 */

/** One stranger as the list of askers gives it. */
export const stranger = (more = {}) => ({ address: "10.0.10.1", listener: "lan", asked: 60, refused: false, reason: "outside", since: 1_798_250_000, ...more });

export const GOOD = Object.freeze({ error: null });
export const DAMAGED = Object.freeze({ error: { code: "BAD_POLICY", field: "rrl.rate" } });
export const UNREAD = Object.freeze({ error: { code: "UNKNOWN", field: null } });

/** Each code with each reason, and the longest of what goes into them. */
export const CASES = Object.freeze([
	{ policy: DAMAGED, strangers: [] },
	{ policy: UNREAD, strangers: [] },
	{ policy: GOOD, strangers: [stranger()] },
	{ policy: GOOD, strangers: [stranger({ reason: "recursion", listener: null })] },
	{ policy: { error: { code: "BAD_POLICY", field: "x".repeat(900) } }, strangers: [] },
	{ policy: GOOD, strangers: Array.from({ length: 64 }, (_, n) => stranger({ address: "fd00::1", listener: `${n}-${"l".repeat(600)}` })) }
]);
