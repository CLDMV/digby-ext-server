/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/stats.mjs
 *	@Date: 2026-12-22T23:00:06-08:00 (1798009206)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:06-08:00 (1798009206)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The counters (CLDMV/digby#13, section 9.3): one plain object, raised in place by the engine and copied
 * by `status()`.
 */

/**
 * A fresh set of counters, every count at 0. `rcode` fills in as codes occur.
 * @returns {object}
 */
export function createStats() {
	return {
		queries: { udp: 0, tcp: 0 },
		replies: { udp: 0, tcp: 0 },
		rcode: {},
		source: { zone: 0, cache: 0, stale: 0, resolver: 0, none: 0 },
		dropped: { malformed: 0, response: 0, limited: 0, send: 0 },
		truncated: { size: 0, limited: 0 },
		cookie: { valid: 0, invalid: 0, none: 0 },
		pending: { now: 0, refused: 0 },
		prefetch: { started: 0, failed: 0, skipped: 0 },
		bodies: { hit: 0, miss: 0 },
		oversize: 0,
		fault: 0
	};
}

/**
 * A copy that shares no object with the counters.
 * @param {object} stats
 * @returns {object}
 */
export function copyStats(stats) {
	const out = {};
	for (const [name, inner] of Object.entries(stats)) out[name] = inner !== null && typeof inner === "object" ? copyStats(inner) : inner;
	return out;
}
