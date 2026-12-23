/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/holds.mjs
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
 * @fileoverview Holds on an index (CLDMV/digby#13, sections 4.3 and 4.7). A hold is kept beside the index, not in it:
 * {@link withHolds} returns a new index with `held` set on the zones concerned. The `prepared` objects are shared between indexes,
 * so a held zone gets a copy and the shared object is never changed.
 */

/** How strict a `held` value is: nothing, `"outside"` (clients outside the LAN) and `"all"`. */
const RANK = { null: 0, outside: 1, all: 2 };

/**
 * A new index in which every zone named by a hold is held, and with `strict` set.
 *
 * `"all"` beats `"outside"`, and a hold never weakens what the index already says: `older` with `lan: true` puts `"outside"` on
 * the entry itself, so when the last hold ends the entry goes back to that, not to null. A hold on a name the index doesn't have
 * marks nothing.
 * @param {object} index - the index as `buildIndex` made it
 * @param {Iterable<{ zone: string, everyone: boolean }>} holds
 * @param {number} strict - the counter, which `buildIndex` can't know
 * @returns {object} the new, frozen index; `index` is unchanged
 */
export function withHolds(index, holds, strict) {
	const level = new Map();
	for (const { zone, everyone } of holds) {
		if (everyone || !level.has(zone)) level.set(zone, everyone ? "all" : "outside");
	}
	let zones = index.zones;
	for (const [zone, held] of level) {
		const prepared = index.zones.get(zone);
		if (prepared === undefined || RANK[held] <= RANK[prepared.held]) continue;
		if (zones === index.zones) zones = new Map(index.zones);
		zones.set(zone, Object.freeze({ ...prepared, held }));
	}
	return Object.freeze({ ...index, zones, strict });
}

/**
 * Whether two indexes of the same zones hold any zone differently.
 * @param {object|null} a
 * @param {object|null} b
 * @returns {boolean}
 */
export function heldDiffers(a, b) {
	if (a === null || b === null) return a !== b;
	for (const [zone, prepared] of b.zones) {
		if ((a.zones.get(zone)?.held ?? null) !== prepared.held) return true;
	}
	return false;
}

/**
 * Whether any zone is held more strictly in `after` than in `before`.
 * @param {object} before
 * @param {object} after
 * @returns {boolean}
 */
export function heldGrew(before, after) {
	for (const [zone, prepared] of after.zones) {
		if (RANK[prepared.held] > RANK[before.zones.get(zone)?.held ?? null]) return true;
	}
	return false;
}
