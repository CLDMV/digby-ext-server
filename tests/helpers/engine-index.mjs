/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/engine-index.mjs
 *	@Date: 2026-12-23T12:25:13-08:00 (1798057513)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:25:13-08:00 (1798057513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview An index built from zone snapshots that may hold byte arrays. `deepFreeze` in `snapshots.mjs` refuses a typed array
 * with elements, so a record that needs one (a DS digest) is written there as hex text under the key `digest`, and this helper
 * copies the snapshots, turns each `digest` into a `Uint8Array`, and freezes everything but the typed arrays (the intake accepts those unfrozen).
 */

import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { container } from "./snapshots.mjs";

/** A copy of a value in which every `digest` text is a `Uint8Array`, frozen all the way down except the typed arrays. */
function thaw(value, key = "") {
	if (key === "digest" && typeof value === "string") return Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
	if (ArrayBuffer.isView(value)) return value;
	if (Array.isArray(value)) return Object.freeze(value.map((item) => thaw(item)));
	if (value !== null && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, thaw(inner, name)])));
	return value;
}

/**
 * The index of some snapshots, as `indexOf` makes it, with byte arrays allowed.
 * @param {object[]} snapshots
 * @param {object} [lists] - `failed`, `disabled` and `older`, as for `indexOf`
 * @returns {object}
 */
export function thawedIndexOf(snapshots, { failed = [], disabled = [], older = [] } = {}) {
	return buildIndex(container({ zones: snapshots.map((snapshot) => thaw(snapshot)), failed, disabled, older }));
}
