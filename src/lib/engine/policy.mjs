/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/policy.mjs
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
 * @fileoverview The policy object (CLDMV/digby#13, section 11.1): its defaults and `readPolicy`, which fills in what is
 * missing, checks every key and returns a frozen, complete object. The unit of each duration is marked in the table.
 */

import { parseRange } from "./address.mjs";

const MIB = 1024 * 1024;

/**
 * One entry per leaf key: `[path, default, min, max]` for numbers, `[path, default]` for booleans. A comment marks the unit;
 * no comment means a count.
 */
const NUMBERS = [
	["edns.size", 1232, 512, 4096], // octets
	["rrl.rate", 20, 0, 10000], // replies per second
	["rrl.window", 15, 1, 3600], // seconds
	["rrl.slip", 2, 0, 10],
	["tcp.idle", 10000, 1000, 120000], // milliseconds
	["tcp.pipeline", 64, 1, 1000],
	["tcp.limit.source", 50, 1, 10000],
	["tcp.limit.total", 500, 1, 10000],
	["cache.size", 64 * MIB, MIB, 1024 * MIB], // octets
	["cache.ttl.min", 0, 0, 3600], // seconds
	["cache.ttl.max", 604800, 60, 604800], // seconds
	["cache.negative.max", 10800, 0, 86400], // seconds
	["cache.failure", 5, 1, 300], // seconds
	["stale.window", 86400, 0, 259200], // seconds
	["stale.wait", 1800, 0, 10000], // milliseconds
	["stale.retry", 30000, 1000, 300000], // milliseconds
	["pending.total", 2000, 1, 20000],
	["pending.client", 100, 1, 2000],
	["pending.internal", 1000, 1, 20000],
	["pending.deadline", 4000, 500, 10000] // milliseconds
];
const BOOLEANS = [
	["any.minimal", true],
	["cookie.enabled", true],
	["stale.enabled", true],
	["prefetch.enabled", true]
];
const MAX_EXEMPT = 256;

/**
 * A plain error the leaf turns into rummage's `answer()`.
 * @param {string} field the nested key, such as `rrl.rate`
 * @param {string} reason
 * @returns {Error}
 */
function bad(field, reason) {
	return Object.assign(new Error(`bad policy: ${field} ${reason}`), { code: "BAD_POLICY", field });
}

/** @param {unknown} value */
function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Set `value` at a dotted path in a nested object, making the objects on the way.
 * @param {object} root
 * @param {string} path
 * @param {unknown} value
 */
function put(root, path, value) {
	const names = path.split(".");
	let at = root;
	for (const name of names.slice(0, -1)) at = at[name] ??= {};
	at[names[names.length - 1]] = value;
}

/**
 * Read a dotted path out of a nested object.
 * @param {object} root
 * @param {string} path
 * @returns {unknown}
 */
function get(root, path) {
	let at = root;
	for (const name of path.split(".")) {
		if (!isObject(at)) return undefined;
		at = at[name];
	}
	return at;
}

/**
 * Freeze an object and every object and array inside it.
 * @param {object} value
 * @returns {object}
 */
function deepFreeze(value) {
	for (const inner of Object.values(value)) if (inner !== null && typeof inner === "object") deepFreeze(inner);
	return Object.freeze(value);
}

const known = new Set();
const base = { rrl: { exempt: [] } };
for (const [path, fallback] of NUMBERS) {
	put(base, path, fallback);
	known.add(path);
}
for (const [path, fallback] of BOOLEANS) {
	put(base, path, fallback);
	known.add(path);
}
known.add("rrl.exempt");

/** The defaults, frozen. */
export const defaults = deepFreeze(base);

/**
 * Walk the given value and refuse any key that is not in the policy, and any section that is not an object.
 * @param {object} value
 * @param {string} prefix
 */
function checkKeys(value, prefix) {
	for (const [name, inner] of Object.entries(value)) {
		const path = prefix + name;
		if (name.includes(".")) throw bad(path, "is not a policy key");
		if (known.has(path)) continue;
		const isSection = [...known].some((key) => key.startsWith(path + "."));
		if (!isSection) throw bad(path, "is not a policy key");
		if (!isObject(inner)) throw bad(path, "must be an object");
		checkKeys(inner, path + ".");
	}
}

/**
 * Validate a policy and return it complete and frozen.
 * @param {unknown} [value] the given keys; missing keys take their defaults
 * @returns {Readonly<object>}
 * @throws {Error} `code: "BAD_POLICY"` and the nested `field`
 */
export function readPolicy(value) {
	const given = value === undefined || value === null ? {} : value;
	if (!isObject(given)) throw bad("policy", "must be an object");
	checkKeys(given, "");
	const out = structuredClone(base);
	for (const [path, , min, max] of NUMBERS) {
		const have = get(given, path);
		if (have === undefined) continue;
		if (!Number.isInteger(have)) throw bad(path, "must be a whole number");
		if (have < min || have > max) throw bad(path, `must be from ${min} to ${max}`);
		put(out, path, have);
	}
	if (out.cache.ttl.min > out.cache.ttl.max) throw bad("cache.ttl.min", `must not be above cache.ttl.max (${out.cache.ttl.max})`);
	for (const [path] of BOOLEANS) {
		const have = get(given, path);
		if (have === undefined) continue;
		if (typeof have !== "boolean") throw bad(path, "must be true or false");
		put(out, path, have);
	}
	const exempt = get(given, "rrl.exempt");
	if (exempt !== undefined) {
		if (!Array.isArray(exempt)) throw bad("rrl.exempt", "must be a list of networks");
		if (exempt.length > MAX_EXEMPT) throw bad("rrl.exempt", `can hold at most ${MAX_EXEMPT} networks`);
		for (let i = 0; i < exempt.length; i++) {
			if (parseRange(exempt[i]) === null) throw bad(`rrl.exempt.${i}`, "must be an address or a network such as 10.0.10.0/24");
		}
		out.rrl.exempt = [...exempt];
	}
	return deepFreeze(out);
}
