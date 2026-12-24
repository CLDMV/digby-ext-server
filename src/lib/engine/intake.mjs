/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/intake.mjs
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
 * @fileoverview Snapshot intake (CLDMV/digby#13, sections 4.2 and 4.3): `buildIndex` validates a zones container and builds the index
 * the engine reads. It imports no socket, rummage or slothlet code, so it refuses with a plain `Error` carrying `code` and `field`;
 * the leaf turns that into rummage's `answer()`.
 *
 * What was prepared for a snapshot is kept in a WeakMap keyed by the frozen snapshot, so a push that repeats an unchanged zone reads
 * only its `zone` (the key check) and nothing else. `builtin.mjs` makes its zones with `prepare` too.
 */

import { fold, isFolded, labels, suffixes } from "./names.mjs";

const KINDS = new Set(["primary", "secondary", "forward", "stub"]);

/**
 * Whether a zone of this kind holds its records itself, so that the engine answers from them.
 * @param {string|null} kind - a snapshot's kind
 * @returns {boolean}
 */
export const isHosted = (kind) => kind === "primary" || kind === "secondary";

/** Snapshot to what was prepared for it: `{ key, disabled, hidden, prepared }`. */
const cache = new WeakMap();

/**
 * Refuse with a plain error. The message names the first problem.
 * @param {string} message
 * @returns {never}
 */
function refuse(message) {
	throw Object.assign(new Error(message), { code: "BAD_SNAPSHOT", field: "snapshot" });
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPlain = (value) => isObject(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * A value for a message: a snapshot that is wrong can hold anything, and a message that throws would hide the refusal.
 * @param {unknown} value
 * @returns {string}
 */
function show(value) {
	try {
		const text = JSON.stringify(value);
		if (text !== undefined) return text;
	} catch {
		// a cycle or a BigInt: fall through to String
	}
	try {
		return String(value);
	} catch {
		return typeof value;
	}
}

/**
 * Check one `failed` or `disabled` list: an array of frozen `{ zone, hidden }`, each zone a folded absolute name, once, in neither
 * `zones` nor `other`.
 * @param {unknown} list
 * @param {string} name - "failed" or "disabled", for the message
 * @param {object} zones - the container's zones
 * @param {Set<string>} other - the names of the other list
 * @returns {{ zone: string, hidden: boolean }[]}
 */
function checkList(list, name, zones, other) {
	if (!Array.isArray(list) || !Object.isFrozen(list)) refuse(`${name} is not a frozen array`);
	const seen = new Set();
	for (const entry of list) {
		if (!isObject(entry) || !Object.isFrozen(entry)) refuse(`${name} holds an entry that is not a frozen { zone, hidden }, got ${show(entry)}`);
		if (!isFolded(entry.zone)) refuse(`${name} entry ${show(entry.zone)} is not a folded absolute name`);
		if (typeof entry.hidden !== "boolean") refuse(`${name} entry "${entry.zone}" has a hidden that is not a boolean`);
		if (seen.has(entry.zone)) refuse(`${name} names "${entry.zone}" twice`);
		if (Object.hasOwn(zones, entry.zone)) refuse(`${name} entry "${entry.zone}" is also in zones`);
		if (other.has(entry.zone)) refuse(`${name} entry "${entry.zone}" is also in the other list`);
		seen.add(entry.zone);
	}
	return list;
}

/**
 * Whether `root` and everything in it is frozen. Typed arrays are skipped: they can't be frozen when they hold anything. It walks
 * with a list rather than by recursion, and enters each object once, so depth and cycles can't hurt.
 * @param {object} root
 * @returns {boolean}
 */
function frozenAllTheWay(root) {
	const seen = new Set([root]);
	const todo = [root];
	while (todo.length > 0) {
		const object = todo.pop();
		if (ArrayBuffer.isView(object)) continue;
		if (!Object.isFrozen(object)) return false;
		for (const value of Object.values(object)) {
			if (value !== null && typeof value === "object" && !seen.has(value)) {
				seen.add(value);
				todo.push(value);
			}
		}
	}
	return true;
}

/**
 * Validate one snapshot that wasn't seen before and prepare it. It is walked to the bottom for the frozen check, once: what was
 * prepared is kept, so an unchanged snapshot is not walked again.
 * @param {string} key
 * @param {object} snapshot
 * @returns {{ key: string, disabled: boolean, hidden: boolean, prepared: object|null }}
 */
export function prepare(key, snapshot) {
	if (!isObject(snapshot) || !frozenAllTheWay(snapshot)) refuse(`the snapshot of "${key}" is not a frozen object all the way down`);
	if (!KINDS.has(snapshot.kind)) refuse(`"${key}" has the kind ${show(snapshot.kind)}`);
	const effective = snapshot.visibility?.effective;
	if (effective !== "all" && effective !== "private") refuse(`"${key}" has a visibility.effective that is not "all" or "private"`);
	const hidden = effective === "private";
	if (snapshot.disabled === true) return { key, disabled: true, hidden, prepared: null };
	let soa = null;
	let negative = null;
	let route = null;
	let held = null;
	if (isHosted(snapshot.kind)) {
		// Zones holds a zone for clients outside when it can't say whether the zone is private (CLDMV/digby#77).
		held = snapshot.held ?? null;
		if (held !== null && held !== "outside") refuse(`"${key}" has a held that is not "outside", got ${show(held)}`);
		const rdata = snapshot.soa?.records?.[0];
		if (!isObject(rdata)) refuse(`"${key}" has no soa.records[0]`);
		if (!Number.isInteger(snapshot.serial)) refuse(`"${key}" has a serial that is not an integer`);
		const apex = snapshot.variants?.all?.nodes;
		if (!isObject(apex) || !Object.hasOwn(apex, key)) refuse(`"${key}" has no variants.all.nodes entry for its own name`);
		const ttl = snapshot.soa.ttl;
		if (!Number.isInteger(ttl) || !Number.isInteger(rdata.minimum)) refuse(`"${key}" has a soa ttl or minimum that is not an integer`);
		// The snapshot's SOA rdata keeps whatever serial it was parsed with, so the server writes the serial in.
		soa = Object.freeze({ name: key, type: 6, class: 1, ttl, data: Object.freeze({ ...rdata, serial: snapshot.serial }) });
		// A negative answer lives for the smaller of the SOA's ttl and its minimum (RFC 2308 section 3).
		negative = Object.freeze({ ...soa, ttl: Math.min(ttl, rdata.minimum) });
	} else {
		const to = snapshot.kind === "forward" ? snapshot.forward?.to : snapshot.stub?.primaries;
		if (!Array.isArray(to)) refuse(`"${key}" has no ${snapshot.kind === "forward" ? "forward.to" : "stub.primaries"} list`);
		if (snapshot.views !== "*" && !Array.isArray(snapshot.views)) refuse(`"${key}" has a views that is not "*" or an array`);
		if (typeof snapshot.fingerprint !== "string" || snapshot.fingerprint === "") refuse(`"${key}" has no fingerprint`);
		route = Object.freeze({ kind: snapshot.kind, id: `${key}#${snapshot.fingerprint}`, zone: key, to });
	}
	const prepared = Object.freeze({ key, snapshot, closed: null, held, hidden, soa, negative, route });
	return { key, disabled: false, hidden, prepared };
}

/**
 * Put `value` at `name` and at every name above it, the root included. A name that has a visible zone at or below it is "all".
 * @param {Map<string, string>} map
 * @param {string} name
 * @param {boolean} hidden
 * @param {boolean} self - whether the name itself is entered, or only its ancestors
 */
function mark(map, name, hidden, self) {
	const value = hidden ? "lan" : "all";
	const enter = (at) => {
		if (value === "all" || !map.has(at)) map.set(at, value);
	};
	if (self) enter(name);
	for (const start of suffixes(name).slice(1)) enter(name.slice(start));
	if (name !== ".") enter(".");
}

/**
 * Count a disabled zone. This is where decision 1 (section 15) is made: under option (a) a disabled zone is absent from `zones` and
 * `above` and only counted here, in `disabled`. Under (b) or (c) the zones that must not be ignored would go into `zones` from here.
 * @param {object} index
 * @param {string} key
 * @param {boolean} hidden
 */
function countDisabled(index, key, hidden) {
	index.count.disabled++;
	index.disabled.at.set(key, hidden ? "lan" : "all");
}

/**
 * Validate a zones container and build its index (section 4.3). The index has `strict` at 0, because it can't know the counter.
 * @param {object} container - `{ version, activation, zones, failed, disabled, older, settled }`, all frozen
 * @returns {{ version: number, strict: number, older: object[], depth: number, zones: Map<string, object>, above: Map<string, "all"|"lan">, disabled: { at: Map<string, "all"|"lan">, above: Map<string, "all"|"lan"> }, count: { zones: number, disabled: number, failed: number } }}
 * @throws {Error&{code: "BAD_SNAPSHOT", field: "snapshot"}} the first problem found; nothing is built
 */
export function buildIndex(container) {
	if (!isObject(container) || !Object.isFrozen(container)) refuse("the container is not a frozen object");
	if (!Number.isInteger(container.version)) refuse("version is not an integer");
	if (typeof container.activation !== "string" || container.activation === "") refuse("activation is not a non-empty string");
	const { zones } = container;
	if (!isPlain(zones) || !Object.isFrozen(zones)) refuse("zones is not a frozen plain object");
	const failedNames = new Set();
	const disabledNames = new Set();
	// Each list is checked against the other, so collect the names first, then check the lists.
	for (const [list, names] of [[container.failed, failedNames], [container.disabled, disabledNames]]) {
		if (Array.isArray(list)) for (const entry of list) if (typeof entry?.zone === "string") names.add(entry.zone);
	}
	const failed = checkList(container.failed, "failed", zones, disabledNames);
	const disabled = checkList(container.disabled, "disabled", zones, failedNames);
	const { older, settled } = container;
	if (!Array.isArray(older) || !Object.isFrozen(older)) refuse("older is not a frozen array");
	if (!Array.isArray(settled) || !Object.isFrozen(settled)) refuse("settled is not a frozen array");
	const lan = new Set();
	const seenOlder = new Set();
	for (const entry of older) {
		if (!isObject(entry) || !Object.isFrozen(entry)) refuse(`older holds an entry that is not frozen, got ${show(entry)}`);
		if (typeof entry.zone !== "string" || !Object.hasOwn(zones, entry.zone)) refuse(`older names ${show(entry.zone)}, which is not in zones`);
		if (seenOlder.has(entry.zone)) refuse(`older names "${entry.zone}" twice`);
		seenOlder.add(entry.zone);
		if (typeof entry.lan !== "boolean") refuse(`older entry "${entry.zone}" has a lan that is not a boolean`);
		if (entry.lan) lan.add(entry.zone);
	}
	if (!settled.every(Number.isInteger)) refuse("settled holds something that is not an integer");

	const index = { version: container.version, strict: 0, older, depth: 0, zones: new Map(), above: new Map(), disabled: { at: new Map(), above: new Map() }, count: { zones: 0, disabled: 0, failed: 0 } };
	for (const key of Object.keys(zones)) {
		const snapshot = zones[key];
		if (!isObject(snapshot)) refuse(`the snapshot of "${key}" is not a frozen object`);
		const seen = cache.get(snapshot);
		// Of an unchanged snapshot, only `zone` is read: the key must still equal it.
		const zone = snapshot.zone;
		if (typeof zone !== "string" || fold(zone) !== key) refuse(`the key "${key}" is not the folded name of its snapshot's zone`);
		if (!isFolded(key)) refuse(`the key "${key}" is not a folded absolute name`);
		let entry = seen;
		if (entry === undefined) {
			// A snapshot that passed once isn't checked again, whatever else this push turns out to hold.
			entry = prepare(key, snapshot);
			cache.set(snapshot, entry);
		}
		if (entry.disabled) {
			countDisabled(index, key, entry.hidden);
			continue;
		}
		index.count.zones++;
		const prepared = lan.has(key) ? Object.freeze({ ...entry.prepared, held: "outside" }) : entry.prepared;
		place(index, key, prepared, labels(key));
	}
	for (const { zone: key, hidden } of failed) {
		index.count.failed++;
		place(index, key, Object.freeze({ key, snapshot: null, closed: "failed", held: null, hidden, soa: null, negative: null, route: null }), labels(key));
	}
	for (const { zone: key, hidden } of disabled) {
		countDisabled(index, key, hidden);
	}
	// The ancestors of the disabled names.
	for (const [key, value] of index.disabled.at) mark(index.disabled.above, key, value === "lan", false);
	index.above = buildAbove(index.zones);
	Object.freeze(index.count);
	Object.freeze(index.disabled);
	return Object.freeze(index);
}

/**
 * Enter a prepared zone in the index.
 * @param {object} index
 * @param {string} key
 * @param {object} prepared
 * @param {number} depth
 */
function place(index, key, prepared, depth) {
	index.zones.set(key, prepared);
	if (depth > index.depth) index.depth = depth;
}

/**
 * The `above` map: the name of every zone and all its ancestors, the root included. The value is "lan" when every zone at or below the
 * name is hidden, else "all".
 * @param {Map<string, object>} zones
 * @returns {Map<string, "all"|"lan">}
 */
function buildAbove(zones) {
	const above = new Map();
	for (const [key, prepared] of zones) mark(above, key, prepared.hidden, true);
	return above;
}
