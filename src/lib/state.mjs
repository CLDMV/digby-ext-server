/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/state.mjs
 *	@Date: 2026-12-01T03:24:06-08:00 (1796124246)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The server's module-state pointers (CLDMV/digby#63 §12.1): the one current snapshot per kind —
 * the compiled views classifier arrives through the granted `snapshot.set` leaf and lands here. The pointer is
 * server-internal: no leaf hands the snapshot out (`snapshot.served` says its version), and the future query path (the server design, G1) reads it through
 * {@link current} like the rest of this package's lib. A leaf's module is per-instance, but a `lib/` import is
 * shared, so the pointer is the same object for every composed leaf of this package. `clearPointers` runs at
 * activate: a fresh boot starts with no snapshot, and the query path must fail closed until views pushes one.
 */

/** The current pointer per kind, keyed by the leaf's kind argument ("views" is the only one §12.1 defines). */
const pointers = new Map();

/**
 * Store `snapshot` as the current pointer for `kind`, replacing any previous one (a second set replaces).
 * @param {string} kind - the snapshot's kind ("views")
 * @param {object} snapshot - the frozen classifier snapshot the leaf validated
 * @returns {void}
 */
export function setCurrent(kind, snapshot) {
	pointers.set(kind, snapshot);
}

/**
 * The current pointer for `kind`, or null when nothing has been set since the last activate.
 * @param {string} kind
 * @returns {object|null}
 */
export function current(kind) {
	return pointers.get(kind) ?? null;
}

/** Drop every pointer — the activate() reset, so no stale snapshot survives a reload into a fresh boot. */
export function clearPointers() {
	pointers.clear();
}
