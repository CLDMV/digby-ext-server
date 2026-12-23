/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/holds.mjs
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
 * @fileoverview The holds that are open (CLDMV/digby#13, sections 4.1, 4.3 and 4.7). A hold is identified by its activation and number
 * together, in `place`, `release`, `settle` and the "in use already" check: the next activation may start at 1 again, and a late undo
 * of the old one must not end its hold.
 *
 * This file keeps the open holds, the last index without them, the activation of the last accepted push, the releases it didn't know
 * (at most {@link REMEMBERED}) and the `strict` counter. `place`, `release` and `settle` each end with one `setCurrent("zones", …)`,
 * so to the engine a hold looks like any other swap. `clear()` empties all of it except the counter, which never goes back.
 *
 * `place` and `release` refuse with a plain `Error` carrying `code` and `field`; the leaves turn that into rummage's `answer()`.
 */

import { isFolded } from "./engine/names.mjs";
import { heldDiffers, heldGrew, withHolds } from "./engine/holds.mjs";
import { current, setCurrent } from "./state.mjs";

/** How many releases of unknown holds are remembered. */
const REMEMBERED = 1000;

/** The open holds, by `number|activation`: `{ zone, everyone, activation, number }`. */
const open = new Map();
/** The releases that came before their hold, oldest first, by the same key: `{ activation, number }`. */
const remembered = new Map();
/** The last index as `buildIndex` made it, without holds. Null until a push is accepted. */
let bare = null;
/** The activation of the last accepted push, or null before any. */
let pushed = null;
/** The counter. It goes up with every hold that changes the index and every push that narrows something. */
let strict = 0;

const keyOf = (activation, number) => `${number}|${activation}`;

/**
 * @param {string} message
 * @param {string} code
 * @param {string} field
 * @returns {never}
 */
function refuse(message, code, field) {
	throw Object.assign(new Error(message), { code, field });
}

/**
 * Check the identity of a hold or release.
 * @param {object} args
 */
function checkIdentity(args) {
	if (typeof args?.activation !== "string" || args.activation === "") refuse("activation is a non-empty string", "BAD_HOLD", "activation");
	if (!Number.isInteger(args?.number)) refuse("number is an integer", "BAD_HOLD", "number");
}

/**
 * Whether a push's index narrows something compared with the one before it (section 4.3). Only entries that aren't the same object are
 * compared, and of an unchanged snapshot nothing is read.
 * @param {object|null} before
 * @param {object} after
 * @returns {boolean}
 */
function narrows(before, after) {
	if (before === null) return false;
	for (const [key, now] of after.zones) {
		const was = before.zones.get(key);
		if (was === undefined || was === now) continue;
		if (now.hidden && !was.hidden) return true;
		if (now.closed !== null && was.closed === null) return true;
		if (now.held === "outside" && was.held !== "outside") return true;
		if (now.snapshot === null || was.snapshot === null || now.snapshot === was.snapshot) continue;
		const next = now.snapshot;
		const prior = was.snapshot;
		if (next.kind !== prior.kind) return true;
		if (prior.stripped == null && next.stripped != null) return true;
		if (differs(prior.views, next.views)) return true;
	}
	return false;
}

/**
 * Whether two view lists differ. The list is "*" or an array of names; order doesn't matter.
 * @param {string|string[]|undefined} a
 * @param {string|string[]|undefined} b
 * @returns {boolean}
 */
function differs(a, b) {
	if (!Array.isArray(a) || !Array.isArray(b)) return a !== b;
	return a.length !== b.length || !a.every((name) => b.includes(name));
}

/** The index to put in place for the holds that are open now. */
const indexNow = () => withHolds(bare, open.values(), strict);

/**
 * Take a hold (section 4.1). It marks the zone in a new index when that makes the zone more strictly held than it is, and raises
 * `strict` then. A hold that changes nothing only adds its number. A hold on a name the index doesn't have marks nothing and is
 * applied to the first index that has the zone; but it still puts a copy of the index in place with `strict` one higher, unless a hold
 * at least as strict is open on that name already. A query from before the zone left may be waiting with its old data, and must not
 * send it after the save returned.
 * @param {{ zone: string, activation: string, number: number, everyone: boolean }} args
 * @returns {void}
 * @throws {Error&{code: "BAD_HOLD"|"HOLD_ENDED", field: string}} a refusal of section 4.1; nothing is marked then
 */
export function place(args) {
	checkIdentity(args);
	const { zone, activation, number, everyone } = args;
	if (!isFolded(zone)) refuse("zone is a folded absolute name", "BAD_HOLD", "zone");
	if (typeof everyone !== "boolean") refuse("everyone is a boolean", "BAD_HOLD", "everyone");
	const key = keyOf(activation, number);
	if (open.has(key)) refuse(`number ${number} is in use already`, "BAD_HOLD", "number");
	if (remembered.has(key)) refuse(`the release of number ${number} came first`, "HOLD_ENDED", "number");
	if (pushed !== null && pushed !== activation) refuse("a push from another activation has been accepted; no later push would name this hold", "HOLD_ENDED", "activation");
	// An open hold on the name that is at least as strict has raised `strict` for this already.
	const first = ![...open.values()].some((other) => other.zone === zone && (other.everyone || !everyone));
	open.set(key, { zone, everyone, activation, number });
	if (bare === null) return;
	const next = withHolds(bare, open.values(), strict + 1);
	if (!(first && !bare.zones.has(zone)) && !heldDiffers(current("zones"), next)) return;
	strict++;
	setCurrent("zones", next);
}

/**
 * End a hold (section 4.1), also when it is gone already. A release for a number that isn't known is remembered, together with its
 * activation, for the check in {@link place}: the two can overtake each other.
 * @param {{ activation: string, number: number }} args
 * @returns {void}
 * @throws {Error&{code: "BAD_HOLD", field: string}} the arguments aren't an activation and a number
 */
export function release(args) {
	checkIdentity(args);
	const key = keyOf(args.activation, args.number);
	if (!open.delete(key)) {
		remembered.delete(key);
		remembered.set(key, { activation: args.activation, number: args.number });
		if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value);
		return;
	}
	if (bare === null) return;
	const next = indexNow();
	if (heldDiffers(current("zones"), next)) setCurrent("zones", next);
}

/**
 * Accept a push: end the holds it names, and every hold of another activation, then put the new index in place with the holds that
 * are left. `strict` goes up when the push takes something away from a client who had it (section 4.3). The caller has validated the
 * push (a refused push never gets here).
 * @param {{ activation: string, settled: number[], index: object }} args - `index` as `buildIndex` made it
 * @returns {void}
 */
export function settle({ activation, settled, index }) {
	// Everything is worked out first; what is kept changes last, so a throw on the way leaves holds, index and `strict` as they were.
	const ended = new Set(settled.map((number) => keyOf(activation, number)));
	const left = [...open].filter(([key, hold]) => hold.activation === activation && !ended.has(key));
	const holds = left.map(([, hold]) => hold);
	const before = current("zones");
	let next = withHolds(index, holds, strict);
	// A hold that was waiting for its zone lands on it now: a query that started before must start again too.
	if (narrows(bare, index) || (before !== null && heldGrew(before, next))) next = withHolds(index, holds, strict + 1);
	open.clear();
	for (const [key, hold] of left) open.set(key, hold);
	for (const [key, entry] of remembered) if (entry.activation !== activation) remembered.delete(key);
	strict = next.strict;
	pushed = activation;
	bare = index;
	setCurrent("zones", next);
}

/** Empty everything except the `strict` counter, which never goes back. Runs at activate, next to `clearPointers()`. */
export function clear() {
	open.clear();
	remembered.clear();
	bare = null;
	pushed = null;
}

/**
 * What is kept, for tests.
 * @returns {{ holds: object[], remembered: object[], pushed: string|null, strict: number }}
 */
export function inspect() {
	return { holds: [...open.values()], remembered: [...remembered.values()], pushed, strict };
}
