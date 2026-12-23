/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/bodies.mjs
 *	@Date: 2026-12-22T23:00:00-08:00 (1797922800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:00-08:00 (1797922800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The store for encoded authoritative answers. Two kinds, `fixed` (answers that hold a record of the type
 * asked) and `volatile` (everything a client can ask for without end), each with its own octet limit and its own
 * oldest-use-first eviction, so a flood of invented names can't push out real ones.
 */

const DEFAULT_LIMIT = Object.freeze({ fixed: 33554432, volatile: 8388608 });

/**
 * What a stored body counts for: its octets, 64 octets per record, 2 per character of the key, and 480 for the objects
 * around them (the map entry, the entry itself, and the body's own offsets, counts, limit and error). The 480 is what a small
 * body really takes beyond its octets, so a full store of small bodies stays near its limit.
 * @param {{ bytes: Uint8Array, records: { answers: number, authorities: number, additionals: number } }} body
 * @param {string} key
 * @returns {number}
 */
export function bodySize(body, key) {
	const { answers, authorities, additionals } = body.records;
	return body.bytes.length + 64 * (answers + authorities + additionals) + 2 * key.length + 480;
}

/** The end of an empty ring: it points at itself both ways. */
function makeRing() {
	const end = { before: null, after: null };
	end.before = end;
	end.after = end;
	return end;
}

/** Take an entry out of its ring. */
function unlink(entry) {
	entry.before.after = entry.after;
	entry.after.before = entry.before;
}

/** Put an entry just before the end of the ring: the newest. */
function append(end, entry) {
	entry.before = end.before;
	entry.after = end;
	end.before.after = entry;
	end.before = entry;
}

/**
 * Make a store.
 * @param {object} options
 * @param {object} options.stats - the engine counters; `bodies.hit` and `bodies.miss` are used
 * @param {{ fixed?: number, volatile?: number }} [options.limit] - octets per kind
 * @returns {{ get: (key: string) => object | null, set: (key: string, body: object, keep: string) => void, drop: () => void, size: () => object }}
 */
export function createBodies({ stats, limit } = {}) {
	const max = { fixed: limit?.fixed ?? DEFAULT_LIMIT.fixed, volatile: limit?.volatile ?? DEFAULT_LIMIT.volatile };
	// key -> { key, body, size, before, after }. The order of use is a ring through the entries, so a use relinks two
	// entries and leaves the Map alone: end.after is the oldest and end.before the newest.
	const maps = { fixed: new Map(), volatile: new Map() };
	const ring = { fixed: makeRing(), volatile: makeRing() };
	const total = { fixed: 0, volatile: 0 };
	let dropped = false;

	function remove(kind, key, entry) {
		maps[kind].delete(key);
		unlink(entry);
		total[kind] -= entry.size;
	}

	function find(key) {
		for (const kind of ["fixed", "volatile"]) {
			const entry = maps[kind].get(key);
			if (entry !== undefined) return { kind, entry };
		}
		return null;
	}

	return {
		get(key) {
			const found = dropped ? null : find(key);
			if (found === null) {
				stats.bodies.miss++;
				return null;
			}
			// it was just used: make it the newest
			unlink(found.entry);
			append(ring[found.kind], found.entry);
			stats.bodies.hit++;
			return found.entry.body;
		},

		set(key, body, keep) {
			if (dropped || (keep !== "fixed" && keep !== "volatile")) return;
			const previous = find(key);
			if (previous !== null) remove(previous.kind, key, previous.entry);
			const size = bodySize(body, key);
			if (size > max[keep]) return;
			const added = { key, body, size, before: null, after: null };
			maps[keep].set(key, added);
			append(ring[keep], added);
			total[keep] += size;
			while (total[keep] > max[keep]) {
				const oldest = ring[keep].after;
				remove(keep, oldest.key, oldest);
			}
		},

		drop() {
			dropped = true;
			for (const kind of ["fixed", "volatile"]) {
				maps[kind].clear();
				ring[kind] = makeRing();
				total[kind] = 0;
			}
		},

		size() {
			const fixed = { entries: maps.fixed.size, size: total.fixed };
			const volatile = { entries: maps.volatile.size, size: total.volatile };
			return { entries: fixed.entries + volatile.entries, size: fixed.size + volatile.size, fixed, volatile };
		}
	};
}
