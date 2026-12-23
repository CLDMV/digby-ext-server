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
 * @fileoverview The store for encoded authoritative answers (design section 7.2). Two kinds, each with its own octet
 * limit and its own oldest-use-first eviction, so a flood of invented names can't push out real ones.
 */

const DEFAULT_LIMIT = Object.freeze({ fixed: 33554432, volatile: 8388608 });

/**
 * What a stored body counts for: its octets, an allowance per record and per key octet pair, and the objects around it.
 * @param {{ bytes: Uint8Array, records: { answers: number, authorities: number, additionals: number } }} body
 * @param {string} key
 * @returns {number}
 */
export function bodySize(body, key) {
	const { answers, authorities, additionals } = body.records;
	return body.bytes.length + 64 * (answers + authorities + additionals) + 2 * key.length + 256;
}

/**
 * Make a store.
 * @param {object} options
 * @param {object} options.stats - the counters of section 9.3
 * @param {{ fixed?: number, volatile?: number }} [options.limit] - octets per kind
 * @returns {{ get: (key: string) => object | null, set: (key: string, body: object, keep: string) => void, drop: () => void, size: () => object }}
 */
export function createBodies({ stats, limit } = {}) {
	const max = { fixed: limit?.fixed ?? DEFAULT_LIMIT.fixed, volatile: limit?.volatile ?? DEFAULT_LIMIT.volatile };
	// key -> { body, size }, in order of use: the first key is the oldest
	const maps = { fixed: new Map(), volatile: new Map() };
	const total = { fixed: 0, volatile: 0 };
	let dropped = false;

	function remove(kind, key, entry) {
		maps[kind].delete(key);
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
			// move it to the end: it was just used
			maps[found.kind].delete(key);
			maps[found.kind].set(key, found.entry);
			stats.bodies.hit++;
			return found.entry.body;
		},

		set(key, body, keep) {
			if (dropped || (keep !== "fixed" && keep !== "volatile")) return;
			const previous = find(key);
			if (previous !== null) remove(previous.kind, key, previous.entry);
			const size = bodySize(body, key);
			if (size > max[keep]) return;
			maps[keep].set(key, { body, size });
			total[keep] += size;
			for (const oldest of maps[keep].keys()) {
				if (total[keep] <= max[keep]) break;
				remove(keep, oldest, maps[keep].get(oldest));
			}
		},

		drop() {
			dropped = true;
			for (const kind of ["fixed", "volatile"]) {
				maps[kind].clear();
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
