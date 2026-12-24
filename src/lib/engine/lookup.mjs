/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/lookup.mjs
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
 * @fileoverview One name in one zone (CLDMV/digby#13, section 6.3). `lookup` walks down from the apex one label at a time, so the
 * topmost zone cut is found first and data under a cut is never served as authoritative (RFC 1034 section 4.3.2 steps 2 and 3b). A
 * missing node proves nothing exists below it, because the compiler creates every empty non-terminal; the last node found is then the
 * closest encloser, and only its wildcard is tried (RFC 4592 section 3.3.1). Pure data: the cost grows with the labels of the name
 * below the apex, never with the number of zones or of records.
 */

import { suffixes } from "./names.mjs";

export const TYPE_NS = 2;
export const TYPE_CNAME = 5;
export const TYPE_SOA = 6;
export const TYPE_HINFO = 13;
export const TYPE_AAAA = 28;
export const TYPE_A = 1;
export const TYPE_DS = 43;
export const TYPE_RRSIG = 46;
export const TYPE_ANY = 255;
export const CLASS_IN = 1;

/** What a client outside gets from a stripped copy that has nothing for its view. */
const EMPTY_NODES = Object.freeze({});

/** Codec records made from one rrset, by rrset: only for an owner that is the node's own name, so a wildcard's expansion isn't kept. */
const made = new WeakMap();

/**
 * The records of one rrset, in the codec's shape. The array and its records are frozen and shared between replies: a reply that has
 * to change anything makes its own.
 * @param {string} owner - the folded owner name
 * @param {number} type
 * @param {{ ttl: number, records: object[] }} rrset
 * @param {boolean} keep - whether to remember them for this rrset (the owner is the node's own name)
 * @returns {readonly object[]}
 */
export function recordsOf(owner, type, rrset, keep) {
	if (keep) {
		const known = made.get(rrset);
		if (known !== undefined && known.owner === owner) return known.records;
	}
	const records = new Array(rrset.records.length);
	for (let i = 0; i < records.length; i++) records[i] = Object.freeze({ name: owner, type, class: CLASS_IN, ttl: rrset.ttl, data: rrset.records[i] });
	Object.freeze(records);
	if (keep) made.set(rrset, { owner, records });
	return records;
}

/** The apex SOA of a prepared zone as an rrset, made once per prepared zone. */
const soaRrsets = new WeakMap();

/**
 * @param {{ soa: { ttl: number, data: object } }} prepared
 * @returns {{ ttl: number, records: object[] }}
 */
export function soaRrset(prepared) {
	let rrset = soaRrsets.get(prepared);
	if (rrset === undefined) {
		rrset = Object.freeze({ ttl: prepared.soa.ttl, records: Object.freeze([prepared.soa.data]) });
		soaRrsets.set(prepared, rrset);
	}
	return rrset;
}

/**
 * The nodes one client is served from: the variant of its view, else `all`; for a client outside the LAN the same rule on `stripped`
 * when the zone has one (RFC 4592 aside, this is what keeps private addresses inside).
 * @param {{ snapshot: object }} prepared
 * @param {{ view: string, isLan: boolean }} client
 * @returns {object} the nodes, by folded name
 */
export function nodesFor(prepared, client) {
	const snapshot = prepared.snapshot;
	const source = !client.isLan && snapshot.stripped !== null && snapshot.stripped !== undefined ? snapshot.stripped : snapshot.variants;
	const variant = Object.hasOwn(source, client.view) ? source[client.view] : source.all;
	if (variant !== undefined) return variant.nodes;
	// A source with no `all` and no entry for the view, a stripped copy included, gives nothing: never the full data.
	return EMPTY_NODES;
}

/**
 * The rrset of a type at a node, or undefined. Object.hasOwn: the rrsets are a plain object keyed by the type number.
 * @param {object} node
 * @param {number} type
 * @returns {{ ttl: number, records: object[], glue?: boolean }|undefined}
 */
export function rrsetOf(node, type) {
	return Object.hasOwn(node.rrsets, type) ? node.rrsets[type] : undefined;
}

/**
 * Look one name up in one zone, in the nodes one client is served from.
 *
 * | kind | meaning |
 * |---|---|
 * | `aside` | something here is set aside (CLDMV/digby#77), by the node's mark `aside: { types, rest, below }`. `below` at a node on the way or at the name, DS included: `node` is null, so nobody takes another name's addresses. The type in `types`, or `rest`, with no rrset of the type: `node` is the one that has the mark. ANY at a marked node with no rrset too |
 * | `cut` | a node below the apex with `delegation`, unless it is the query name and the type is DS. `name` and `node` are the cut's |
 * | `data` | the node has the type. `rrset`, `owner` |
 * | `cname` | the node has a CNAME and not the type (type isn't CNAME or ANY). `rrset` is the CNAME |
 * | `nodata` | the node exists (an empty non-terminal included) and lacks the type |
 * | `any` | the type is ANY and the node exists. `node` |
 * | `nxdomain` | no node and no wildcard |
 * | `fault` | the closest encloser's wildcard is a delegation: RFC 4592 section 4.2 leaves that undefined |
 *
 * For a wildcard match `wildcard` is the wildcard's own name, `owner` is the query name, and `node` is the wildcard's node (null
 * for a wildcard with `below`).
 * @param {{ key: string, soa: object|null }} prepared - a primary or secondary zone
 * @param {object} nodes - from {@link nodesFor}
 * @param {string} name - the folded query name, at or below the zone
 * @param {number} type
 * @returns {{ kind: string, name: string, owner: string, node: object|null, rrset: object|null, wildcard: string|null, closest: string }}
 */
export function lookup(prepared, nodes, name, type) {
	const key = prepared.key;
	const starts = suffixes(name);
	// Where the apex begins inside the name. The root has no label of its own, so for it every label of the name is below it.
	const apex = key === "." ? name.length : name.length - key.length;
	let at = starts.length - 1;
	while (at >= 0 && starts[at] >= apex) at--;
	let encloser = key;
	let node = Object.hasOwn(nodes, key) ? nodes[key] : null;
	// The mark of the last node walked, so that each node's is read once. The apex has no `below`.
	let aside;
	for (; at >= 0; at--) {
		const candidate = name.slice(starts[at]);
		if (!Object.hasOwn(nodes, candidate)) {
			return missing(nodes, name, type, encloser);
		}
		const below = nodes[candidate];
		aside = below.aside;
		if (aside?.below) return { kind: "aside", name: candidate, owner: candidate, node: null, rrset: null, wildcard: null, closest: encloser };
		if (below.delegation && !(candidate === name && type === TYPE_DS)) return { kind: "cut", name: candidate, owner: candidate, node: below, rrset: null, wildcard: null, closest: encloser };
		encloser = candidate;
		node = below;
	}
	return exact(prepared, node, name, type, null, encloser, encloser === key ? node?.aside : aside);
}

/**
 * The name has no node: try the wildcard of the closest encloser (RFC 4592 section 3.3.1), else NXDOMAIN (RFC 1034 step 3c).
 * @param {object} nodes
 * @param {string} name
 * @param {number} type
 * @param {string} encloser
 * @returns {object}
 */
function missing(nodes, name, type, encloser) {
	const wildcard = encloser === "." ? "*." : `*.${encloser}`;
	if (!Object.hasOwn(nodes, wildcard)) return { kind: "nxdomain", name, owner: name, node: null, rrset: null, wildcard: null, closest: encloser };
	const node = nodes[wildcard];
	const aside = node.aside;
	if (aside?.below) return { kind: "aside", name, owner: name, node: null, rrset: null, wildcard, closest: encloser };
	if (node.delegation) return { kind: "fault", name, owner: name, node, rrset: null, wildcard, closest: encloser };
	return exact(null, node, name, type, wildcard, encloser, aside);
}

/**
 * The name matches a node, its own or a wildcard's.
 * @param {object|null} prepared - null for a wildcard match, which is never the apex
 * @param {object|null} node
 * @param {string} name
 * @param {number} type
 * @param {string|null} wildcard
 * @param {string} closest
 * @param {{ types: number[], rest: boolean }|undefined} aside - the node's mark
 * @returns {object}
 */
function exact(prepared, node, name, type, wildcard, closest, aside) {
	const out = { kind: "nodata", name, owner: name, node, rrset: null, wildcard, closest };
	if (node === null) return out;
	if (type === TYPE_ANY) {
		out.kind = aside !== undefined && Object.keys(node.rrsets).length === 0 ? "aside" : "any";
		return out;
	}
	// At the apex the SOA comes from the prepared zone, whose serial is the snapshot's (the stored rrset keeps the old one).
	if (type === TYPE_SOA && prepared !== null && prepared.soa !== null && name === prepared.key) {
		out.kind = "data";
		out.rrset = soaRrset(prepared);
		return out;
	}
	const rrset = rrsetOf(node, type);
	if (rrset !== undefined) {
		out.kind = "data";
		out.rrset = rrset;
		return out;
	}
	// Before the CNAME: a closed type is never answered by another record.
	if (aside !== undefined && (aside.rest || aside.types.includes(type))) {
		out.kind = "aside";
		return out;
	}
	if (type !== TYPE_CNAME) {
		const cname = rrsetOf(node, TYPE_CNAME);
		if (cname !== undefined) {
			out.kind = "cname";
			out.rrset = cname;
		}
	}
	return out;
}
