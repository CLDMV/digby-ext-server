/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/zone.mjs
 *	@Date: 2026-12-23T11:00:00-08:00 (1798052400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T11:00:00-08:00 (1798052400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Which zone answers (CLDMV/digby#13, sections 6.2, 3.3 and 21.3; CLDMV/digby#72): `findZone`, `stops` and `address`.
 * Pure data: no codec, socket, rummage or slothlet code. The cost of `findZone` is one map lookup for each suffix of the name that has
 * no more labels than the deepest zone, so it grows with that depth and never with the number of zones. When no zone but the root is
 * found there, the built-in zones are asked, which costs one lookup more for an ordinary name. `stops` and `address` are built on it and take the
 * index they were made from, so what they say can't change under a query (clause 6 of the review of section 21).
 */

import { builtinZone } from "./builtin.mjs";
import { extended } from "./extended.mjs";
import { isHosted } from "./intake.mjs";
import { fold, suffixes } from "./names.mjs";
import { TYPE_A, TYPE_AAAA, TYPE_CNAME, TYPE_DS, TYPE_NS, lookup, nodesFor, rrsetOf } from "./lookup.mjs";

/** The deepest disabled zone of an index, by the `disabled` object that indexes made from one push share. */
const disabledDepths = new WeakMap();

/**
 * The most labels any zone of this index has, the disabled ones included. Worked out once for each set of disabled zones.
 * @param {object} index
 * @returns {number}
 */
function depthOf(index) {
	const at = index.disabled.at;
	if (at.size === 0) return index.depth;
	let depth = disabledDepths.get(index.disabled);
	if (depth === undefined) {
		depth = 0;
		for (const key of at.keys()) depth = Math.max(depth, suffixes(key).length);
		disabledDepths.set(index.disabled, depth);
	}
	return Math.max(index.depth, depth);
}

/**
 * A disabled zone as its own kind of found zone. The shape is the prepared zone's, with `closed: "disabled"` (section 4.3 names it for
 * decision 1 (b) and (c)), so that what a disabled zone answers is decided in one place only ({@link disabledAnswer}).
 * @param {string} key
 * @param {"all"|"lan"} value
 * @returns {object}
 */
function disabledZone(key, value) {
	return Object.freeze({ key, snapshot: null, closed: "disabled", held: null, hidden: value === "lan", soa: null, negative: null, route: null });
}

/**
 * The closest zone a client may see that is at or above a name, or null. The suffixes go from the longest to the shortest and those
 * with more labels than the deepest zone are skipped. Then comes the built-in zone of a reserved name (`builtin.mjs`), and the root
 * last, so that a stored forward zone for `.` works and never takes a reserved name outside. A hidden
 * zone is skipped for a client outside the LAN: it is absent, and the search goes on. A disabled zone is found as its own kind.
 * DS at a zone's own name belongs to the parent's side: the caller handles that (section 6.9), this finds the zone at the name.
 * @param {object} index
 * @param {string} name - folded
 * @param {{ lan: boolean, builtin?: boolean }} options - `builtin: false` passes the built-in zones over, for a search for stored ones
 * @returns {object|null} a prepared zone (a built-in one has `builtin: true`), a disabled zone ({@link kindOf} says which), or null
 */
export function findZone(index, name, { lan, builtin = true }) {
	const starts = suffixes(name);
	const zones = index.zones;
	const disabled = index.disabled.at;
	const hasDisabled = disabled.size > 0;
	for (let i = Math.max(0, starts.length - depthOf(index)); i < starts.length; i++) {
		const candidate = i === 0 ? name : name.slice(starts[i]);
		const zone = zones.get(candidate);
		if (zone !== undefined && (lan || !zone.hidden)) return zone;
		if (hasDisabled) {
			const value = disabled.get(candidate);
			if (value !== undefined && (lan || value === "all")) return disabledZone(candidate, value);
		}
	}
	const own = builtin ? builtinZone(name) : null;
	if (own !== null) return own;
	const root = zones.get(".");
	if (root !== undefined && (lan || !root.hidden)) return root;
	if (hasDisabled) {
		const value = disabled.get(".");
		if (value !== undefined && (lan || value === "all")) return disabledZone(".", value);
	}
	return null;
}

/**
 * What kind of zone was found.
 * @param {object} found
 * @returns {"primary"|"secondary"|"forward"|"stub"|"failed"|"disabled"}
 */
export function kindOf(found) {
	return found.closed === null ? found.snapshot.kind : found.closed;
}

/**
 * Whether a zone is held for this client: `"all"`, or `"outside"` with a client outside the LAN.
 * @param {{ held: string|null }} found
 * @param {{ isLan: boolean }} client
 * @returns {boolean}
 */
export function heldFor(found, client) {
	return found.held === "all" || (found.held === "outside" && !client.isLan);
}

/**
 * Whether the client's view may use a forward or stub zone.
 * @param {{ snapshot: { views: "*"|string[] } }} found
 * @param {{ view: string }} client
 * @returns {boolean}
 */
export function viewMayUse(found, client) {
	const views = found.snapshot.views;
	return views === "*" || views.includes(client.view);
}

/**
 * Whether `name` is `zone` or below it. A dot counts as a separator only when it isn't escaped.
 * @param {string} name - folded
 * @param {string} zone - folded
 * @returns {boolean}
 */
export function isAtOrBelow(name, zone) {
	if (zone === ".") return true;
	if (name === zone) return true;
	const at = name.length - zone.length;
	return at > 0 && name.endsWith(zone) && suffixes(name).includes(at);
}

/**
 * The name above a name, or null for the root.
 * @param {string} name
 * @returns {string|null}
 */
export function parentName(name) {
	if (name === ".") return null;
	const starts = suffixes(name);
	return starts.length <= 1 ? "." : name.slice(starts[1]);
}

/**
 * The next shorter zone a client may see above a zone's own name, or null.
 * @param {object} index
 * @param {string} key - the zone's name
 * @param {boolean} lan
 * @param {{ builtin?: boolean }} [options] - `builtin: false`: the next stored zone, for what only a stored one can hold, a delegation
 * @returns {object|null}
 */
export function parentZone(index, key, lan, { builtin = true } = {}) {
	const above = parentName(key);
	return above === null ? null : findZone(index, above, { lan, builtin });
}

/**
 * What a disabled zone answers, in one place. DECISION 1 (section 15) IS OPEN: the user has not yet said whether a switched-off zone
 * answers as if it were absent, with SERVFAIL for everyone, or with SERVFAIL for a private zone only. This stand-in is none of the
 * three. A name in the zone gets SERVFAIL with extended error 14 (Not Ready), which gives a private name away to nobody and doesn't say
 * that the name doesn't exist. A name above the zone is not covered: `settle` still answers NXDOMAIN for it (the zone is not in
 * `above`), which is right under option (a) and wrong under (b) and (c). `findZone` only returns a disabled zone to a client that may
 * see it.
 * @returns {{ rcode: number, error: { code: number, text: string } }}
 */
export function disabledAnswer() {
	return { rcode: 2, error: extended(14) };
}

/**
 * The A and AAAA addresses a node holds, the A records first. A node with a CNAME has none: an alias can't hold the name of a server
 * (RFC 2181 section 10.3).
 * @param {object} node
 * @returns {string[]}
 */
function addressesOf(node) {
	if (rrsetOf(node, TYPE_CNAME) !== undefined) return [];
	const out = [];
	const a = rrsetOf(node, TYPE_A);
	if (a !== undefined) for (const record of a.records) out.push(record.address);
	const aaaa = rrsetOf(node, TYPE_AAAA);
	if (aaaa !== undefined) for (const record of aaaa.records) out.push(record.address);
	return out;
}

/**
 * A name server at or below the delegation in use whose A or AAAA is set aside in one of our hosted zones (CLDMV/digby#77): the
 * addresses that are left, or an empty list, so that no other server of the delegation is asked for it. Null in every other case:
 * the delegation's own servers are asked, as for any name there. `lookup` isn't used: it would stop at the cut. `below` doesn't
 * count here.
 * @param {object} zone - the closest zone at or above the name
 * @param {{ view: string, isLan: boolean }} client
 * @param {string} name - folded
 * @returns {{ addresses: string[] }|null}
 */
function leftBelowCut(zone, client, name) {
	if (zone.closed !== null || !isHosted(zone.snapshot.kind)) return null;
	const nodes = nodesFor(zone, client);
	if (!Object.hasOwn(nodes, name)) return null;
	const node = nodes[name];
	const aside = node.aside;
	if (aside === undefined) return null;
	const closed = (type) => aside.types.includes(type) || (aside.rest && rrsetOf(node, type) === undefined);
	return closed(TYPE_A) || closed(TYPE_AAAA) ? { addresses: addressesOf(node) } : null;
}

/**
 * Whether a zone found gives no name server an address: a failed or disabled one, and a built-in one, whose `localhost.` would send
 * the resolver to this machine.
 * @param {object} zone
 * @returns {boolean}
 */
const namesNoServer = (zone) => zone.closed !== null || zone.builtin === true;

/**
 * The addresses of a name server's host name for this client, looked up as an ordinary A and AAAA question in the zones it may see: a
 * hosted zone, a wildcard and `stripped` included, glue at or below a cut first (RFC 1034 section 4.3.2 step 3b: "whatever addresses are
 * available"). A name in a held, failed, disabled, built-in, forward or stub zone has none here.
 * @param {object} index
 * @param {{ view: string, isLan: boolean }} client
 * @param {string} target - folded
 * @returns {string[]}
 */
function serverAddresses(index, client, target) {
	const zone = findZone(index, target, { lan: client.isLan });
	if (zone === null || namesNoServer(zone) || heldFor(zone, client)) return [];
	const kind = zone.snapshot.kind;
	if (!isHosted(kind)) return [];
	const nodes = nodesFor(zone, client);
	if (Object.hasOwn(nodes, target)) return addressesOf(nodes[target]);
	const found = lookup(zone, nodes, target, TYPE_A);
	return found.node !== null && found.kind !== "cut" && found.kind !== "fault" ? addressesOf(found.node) : [];
}

/**
 * The route for a cut in a hosted zone (section 6.5): its NS targets, each with the addresses this client may see. A target with none
 * stays in the list with `addresses: []`. The id names the exact servers, so a client that may not see a private address gets another.
 * @param {object} index
 * @param {{ view: string, isLan: boolean }} client
 * @param {string} cut - the cut's folded name
 * @param {object} node - the cut's node
 * @returns {{ kind: "delegation", id: string, zone: string, servers: { name: string, addresses: string[] }[] }}
 */
export function delegationRoute(index, client, cut, node) {
	const servers = [];
	const seen = new Set();
	const ns = rrsetOf(node, TYPE_NS);
	if (ns !== undefined) {
		for (const record of ns.records) {
			const name = fold(record.target);
			if (seen.has(name)) continue;
			seen.add(name);
			servers.push({ name, addresses: serverAddresses(index, client, name) });
		}
	}
	const named = servers
		.map((server) => `${server.name}=${[...server.addresses].sort().join(",")}`)
		.sort()
		.join(";");
	return { kind: "delegation", id: `cut#${cut}#${named}`, zone: cut, servers };
}

/** @returns {{ addresses: string[] }} a fresh answer: this host has no address, and nobody is asked */
const none = () => ({ addresses: [] });

/**
 * What the answer to `address` is, without the safety net.
 * @param {object} index
 * @param {{ view: string, isLan: boolean }} client
 * @param {string} host
 * @param {object|null} from
 * @param {object|null} stats
 * @returns {null|{ addresses: string[] }|{ route: object }}
 */
function addressOf(index, client, host, from, stats) {
	const name = fold(host);
	const lan = client.isLan;
	const zone = findZone(index, name, { lan });
	if (zone === null) {
		// Only in a zone hidden from this client: a server that only a private one named has no address and is never asked
		// outside, but a name public DNS gave already is looked up as usual, and the zone counts as absent.
		if (!lan) {
			const hidden = findZone(index, name, { lan: true });
			if (hidden !== null) return from === null || from === undefined ? null : none();
		}
		return null;
	}
	// A held zone (21.3), after the lines for a hidden one: a client from whom the zone was hidden learns nothing new from a hold.
	if (heldFor(zone, client)) return none();
	// The delegated zone in use: at or below the cut of a delegation, with no closer zone of ours, its own servers are asked,
	// except for a host whose address is set aside here.
	if (from !== null && from !== undefined && from.kind === "delegation" && typeof from.zone === "string" && isAtOrBelow(name, from.zone) && !isAtOrBelow(zone.key, from.zone)) return leftBelowCut(zone, client, name);
	if (namesNoServer(zone)) return none();
	const kind = zone.snapshot.kind;
	if (kind === "forward" || kind === "stub") return viewMayUse(zone, client) ? { route: zone.route } : none();
	const nodes = nodesFor(zone, client);
	const found = lookup(zone, nodes, name, TYPE_A);
	if (found.kind === "cut") return { route: delegationRoute(index, client, found.name, found.node) };
	if (found.kind === "fault") {
		if (stats !== null && stats !== undefined) stats.fault++;
		return none();
	}
	return found.node === null ? none() : { addresses: addressesOf(found.node) };
}

/**
 * Where a name server is (section 3.3). Answers for the same index and the same `from` the same each time, and the same for a `from`
 * copied through JSON: only `from.kind` and `from.zone` are read. Never throws: a fault answers `{ addresses: [] }` and is counted.
 * @param {object} index
 * @param {{ view: string, isLan: boolean }} client
 * @param {string} host
 * @param {object|null} from - the route that gave the host name, `{ kind: "server", name }`, or null for public DNS
 * @param {object|null} [stats]
 * @returns {null|{ addresses: string[] }|{ route: object }}
 */
export function address(index, client, host, from, stats = null) {
	try {
		return addressOf(index, client, host, from, stats);
	} catch {
		if (stats !== null && stats !== undefined) stats.fault++;
		return none();
	}
}

/**
 * Whether the resolver should end a chain at a CNAME target and hand it back (section 3.3). The first line that fits counts; only
 * `route.kind`, `route.zone` and the zone found are read, so a copy of the route made through JSON says the same. Never throws: if the
 * zone search does, it answers true and counts a fault, so nothing leaves.
 * @param {object} index
 * @param {string} name - the target
 * @param {{ lan: boolean, route?: object|null, type: number, stats?: object|null }} options
 * @returns {boolean}
 */
export function stops(index, name, { lan, route = null, type, stats = null }) {
	try {
		const target = fold(name);
		if (type === TYPE_DS && route !== null && route.zone === target) return true;
		const found = findZone(index, target, { lan });
		if (found === null) return false;
		if (route !== null && (route.kind === "forward" || route.kind === "stub") && found.key === route.zone) return false;
		if (route !== null && route.kind === "delegation" && isAtOrBelow(target, route.zone) && !isAtOrBelow(found.key, route.zone)) return false;
		return true;
	} catch {
		if (stats !== null && stats !== undefined) stats.fault++;
		return true;
	}
}
