/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/builtin.mjs
 *	@Date: 2026-12-24T12:00:00-08:00 (1798142400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T12:00:00-08:00 (1798142400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The built-in zones (CLDMV/digby#72): names that must not be asked in public are answered here. There is one for each
 * name of `reserved.mjs`, the only list, made once, in the shape a pushed zone is prepared in, with `builtin: true` and `denied`.
 * `findZone` finds one when no stored zone but `.` covers the name, and also when a switched-off zone stands between the name and a
 * zone that would send it away. Every TTL is 60, so that a zone made later is seen within a minute.
 *
 * A zone holds a SOA and an NS with its own name (RFC 6303 section 3). `localhost.` and the names below it have the loopback
 * addresses (RFC 6761 section 6.3). Below `resolver.arpa.` every name is there and has nothing (RFC 9462 section 6.4). The `denied`
 * ones don't exist, the name itself included (RFC 6761 section 6.4, RFC 6762 section 22.1, RFC 7686 section 2).
 *
 * Below `localhost.` and `resolver.arpa.` the rest of a name is matched by a wildcard, so a name below `*.localhost.` or
 * `*.resolver.arpa.` itself, such as `a.*.localhost.`, follows the wildcard rules (RFC 4592 section 3.3.1) and does not exist. It is
 * not asked in public either.
 */

import { prepare } from "./intake.mjs";
import { TYPE_A, TYPE_AAAA, TYPE_NS, TYPE_SOA } from "./lookup.mjs";
import { suffixes } from "./names.mjs";
import { reserved } from "./reserved.mjs";

const TTL = 60;
const DENIED = new Set(["invalid.", "local.", "onion."]);

/**
 * A frozen node with one record of each type given.
 * @param {[number, object][]} [records] - type and record data
 * @returns {object}
 */
function node(records = []) {
	const rrsets = Object.fromEntries(records.map(([type, data]) => [type, Object.freeze({ ttl: TTL, records: Object.freeze([Object.freeze(data)]) })]));
	return Object.freeze({ ent: false, delegation: false, glue: false, rrsets: Object.freeze(rrsets) });
}

/** The two addresses of `localhost.` and every name below it. */
const loopback = () => [
	[TYPE_A, { address: "127.0.0.1" }],
	[TYPE_AAAA, { address: "::1" }]
];

/**
 * The prepared zone of one listed name. `prepare` of the intake makes it, from a snapshot written here.
 * @param {string} key
 * @returns {object}
 */
function make(key) {
	const soa = Object.freeze({ mname: key, rname: "nobody.invalid.", serial: 1, refresh: 3600, retry: 1200, expire: 604800, minimum: TTL });
	const nodes = {};
	if (key === "localhost.") {
		nodes[key] = node([...loopback(), [TYPE_SOA, soa]]);
		nodes[`*.${key}`] = node(loopback());
	} else {
		nodes[key] = node([
			[TYPE_NS, { target: key }],
			[TYPE_SOA, soa]
		]);
		if (key === "resolver.arpa.") nodes[`*.${key}`] = node();
	}
	const snapshot = Object.freeze({
		zone: key,
		kind: "primary",
		views: "*",
		stripped: null,
		serial: 1,
		soa: Object.freeze({ ttl: TTL, records: Object.freeze([soa]) }),
		variants: Object.freeze({ all: Object.freeze({ nodes: Object.freeze(nodes) }) }),
		visibility: Object.freeze({ effective: "all" })
	});
	return Object.freeze({ ...prepare(key, snapshot).prepared, builtin: true, denied: DENIED.has(key) });
}

const zones = new Map([...reserved.keys()].map((key) => [key, make(key)]));

/** The last label of every listed name: a name that ends in none of them costs one lookup. */
const lasts = new Set([...zones.keys()].map((key) => key.slice(suffixes(key).at(-1))));

/**
 * The zone of the listed name at or above a name, or null. No listed name is below another.
 * @param {string} name - folded
 * @returns {object|null}
 */
export function builtinZone(name) {
	const starts = suffixes(name);
	if (starts.length === 0 || !lasts.has(name.slice(starts.at(-1)))) return null;
	for (let i = starts.length - 1; i >= 0; i--) {
		const zone = zones.get(name.slice(starts[i]));
		if (zone !== undefined) return zone;
	}
	return null;
}
