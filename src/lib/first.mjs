/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/first.mjs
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
 * @fileoverview Since when a finding has been there, for those whose source gives no time (CLDMV/digby#18). In memory only: a
 * restart begins anew, and health keeps the earliest time it was told.
 */

/**
 * @param {{ now: () => number }} options milliseconds since 1970
 * @returns {{ of: (key: string) => number, end: () => void }} `of`: when this was first asked for; `end`, after each list,
 *   forgets what wasn't asked for in it, so one that comes back is new
 */
export function createFirst({ now }) {
	const seen = new Map();
	const asked = new Set();
	return {
		of(key) {
			asked.add(key);
			if (!seen.has(key)) seen.set(key, now());
			return seen.get(key);
		},
		end() {
			for (const key of seen.keys()) if (!asked.has(key)) seen.delete(key);
			asked.clear();
		}
	};
}

let held = null;

/** What the server's `activate` holds, or null to let go of it. */
export function holdFirst(first) {
	held = first;
}

/** The one held, or null. */
export const firstHeld = () => held;
