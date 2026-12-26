/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/answer.mjs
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
 * @fileoverview The whole authoritative answer (CLDMV/digby#13, sections 5, 6.4 to 6.9): `answer` takes a question to a result, following
 * CNAMEs through the zones; `resume` takes the resolver's part of a chain and goes on; `settle` is the one place that stops an NXDOMAIN
 * for a name at or above a zone of ours (6.8); `brief` then limits to 60 seconds what a client may keep about the names of a
 * switched-off zone (6.10). A reserved
 * name that no stored zone covers is answered by its built-in zone (CLDMV/digby#72). Pure data: no codec, socket, rummage or slothlet
 * code. The result is the one shape of section 6.4, fixed for S2, S3 and S6.
 *
 * A result's record arrays may be shared with the zone's records and with other results, and are frozen: whoever has to change one makes
 * its own.
 */

import { extended } from "./extended.mjs";
import { isHosted } from "./intake.mjs";
import { fold, followsNone } from "./names.mjs";
import {
	CLASS_IN,
	TYPE_ANY,
	TYPE_CNAME,
	TYPE_DS,
	TYPE_HINFO,
	TYPE_NS,
	TYPE_A,
	TYPE_AAAA,
	TYPE_RRSIG,
	TYPE_SOA,
	lookup,
	nodesFor,
	recordsOf,
	rrsetOf,
	soaRrset
} from "./lookup.mjs";
import { hasProof, reservedEntry } from "./reserved.mjs";
import { TRANSPORTS } from "./transport.mjs";
import { briefs, delegationRoute, findZone, heldFor, insideDisabled, parentName, parentZone, seen, stops, viewMayUse } from "./zone.mjs";

/** The most CNAMEs one answer follows. The 17th is SERVFAIL (RFC 1034 section 3.6.2: loops are "signalled as an error"). */
const MAX_LINKS = 16;
const NOERROR = 0;
const SERVFAIL = 2;
const NXDOMAIN = 3;
const REFUSED = 5;
/** What `cache.failure` is by default, in seconds: the TTL a "no DS" may have when the proof could not be fetched (6.9). */
const FAILURE_TTL = 5;
/** The most a TTL about the names of a switched-off zone may be, in seconds (6.10). */
const BRIEF_TTL = 60;
const TYPE_DNAME = 39;
const TYPE_NSEC = 47;
const TYPE_NSEC3 = 50;

const EMPTY = Object.freeze([]);
/** What a step says when the zone itself answered it. */
const HOSTED = new Set(["data", "cname", "nodata", "nxdomain", "cut", "any"]);
/** HINFO "RFC8482" "" (RFC 8482 section 4.2): two character strings, the second empty. */
const HINFO_DATA = new Uint8Array([7, 82, 70, 67, 56, 52, 56, 50, 0]);

/** The one-record lists that hold a zone's negative SOA, made once per prepared zone. */
const negatives = new WeakMap();

/**
 * @param {{ negative: object }} prepared
 * @returns {readonly object[]}
 */
function negativeOf(prepared) {
	let list = negatives.get(prepared);
	if (list === undefined) {
		list = Object.freeze([prepared.negative]);
		negatives.set(prepared, list);
	}
	return list;
}

/**
 * The context of one call: what every step needs and none changes.
 * @param {object} index
 * @param {object} client
 * @param {object} options
 * @param {number} type
 * @param {number} cls
 * @returns {object}
 */
function context(index, client, options, type, cls) {
	return {
		index,
		client,
		lan: client.isLan,
		options,
		type,
		cls,
		stats: options.stats ?? null,
		dnssec: options.dnssec?.wanted === true,
		canAsk: client.recursion === true && options.recurse === true,
		wild: false
	};
}

/**
 * A fresh result for a question.
 * @param {string} name
 * @returns {object}
 */
function begin(name) {
	return {
		rcode: NOERROR,
		aa: false,
		ad: false,
		answers: EMPTY,
		authorities: EMPTY,
		additionals: EMPTY,
		error: null,
		limit: { kind: "answer", name },
		keep: null,
		source: "none",
		pending: null,
		chain: { links: 0, seen: new Set([name]), name },
		zone: null,
		steps: []
	};
}

/**
 * Add records to a section. The first records are the shared list itself; later ones make a new list.
 * @param {object} result
 * @param {"answers"|"authorities"|"additionals"} section
 * @param {readonly object[]} records
 */
function add(result, section, records) {
	if (records.length === 0) return;
	result[section] = result[section].length === 0 ? records : result[section].concat(records);
}

/**
 * An error reply: SERVFAIL or REFUSED, nothing in any section (REFUSED with a chain keeps it, see {@link refuse}).
 * @param {object} result
 * @param {number} rcode
 * @param {{ code: number, text: string }|null} error
 */
function fail(result, rcode, error) {
	result.rcode = rcode;
	result.aa = false;
	result.ad = false;
	result.answers = EMPTY;
	result.authorities = EMPTY;
	result.additionals = EMPTY;
	result.error = error;
	result.limit = { kind: "error", name: "" };
	result.pending = null;
}

/** SERVFAIL with extended error 14, Not Ready: a failed or held zone, and a record set aside. */
function notReady(result) {
	fail(result, SERVFAIL, extended(14));
}

/**
 * REFUSED. A chain keeps what it holds: the rcode is that of the last step (RFC 6604 section 3), and NOERROR would tell the client
 * that the name has no address.
 * @param {object} result
 */
function refuse(result) {
	const { answers, aa } = result;
	fail(result, REFUSED, null);
	result.answers = answers;
	// AA describes the first owner name (RFC 1035 4.1.1): a chain that began in a hosted zone keeps it.
	result.aa = aa;
}

/**
 * Whether this is the first name of the question: no CNAME has been followed.
 * @param {object} result
 * @returns {boolean}
 */
const isDirect = (result) => result.chain.links === 0;

/**
 * Set `pending`: the resolver must finish this.
 * @param {object} ctx
 * @param {object} result
 * @param {string} name
 * @param {object|null} route
 * @param {boolean} proof
 */
function ask(ctx, result, name, route, proof) {
	result.rcode = NOERROR;
	result.pending = { question: { name, type: ctx.type, class: ctx.cls }, route, proof, reply: null };
	// Nothing is wrong with the answer so far, and nothing hosted is in it unless a record was added.
	if (result.answers.length === 0) result.ad = true;
}

/**
 * A name that needs the resolver: outside the zones, in a forward or stub zone, or a DS question asked above.
 *
 * - The question itself: no recursion, or a view that may not use the zone, is REFUSED; otherwise `pending`. RD=0 gives `pending` too:
 *   the engine answers from the cache if it can, and never starts a call without RD (section 5).
 * - A name reached through a CNAME: with recursion and RD, `pending`, or REFUSED with the chain when the view may not use the zone;
 *   otherwise the reply is the chain so far, NOERROR (6.4).
 * - ANY is answered with HINFO and never asked (RFC 8482 section 4.2), or REFUSED where another type would be.
 * @param {object} ctx
 * @param {object} result
 * @param {string} name
 * @param {object|null} route
 * @param {boolean} usable - whether the client's view may use the zone, true outside
 * @param {boolean} [proof]
 */
function needResolver(ctx, result, name, route, usable, proof = false) {
	const direct = isDirect(result);
	const { client } = ctx;
	if (direct) {
		if (client.recursion !== true || !usable) return refuse(result);
		if (ctx.type === TYPE_ANY) return hinfo(ctx, result, name);
		return ask(ctx, result, name, route, proof);
	}
	if (ctx.canAsk && !usable) return refuse(result);
	if (ctx.canAsk) return ask(ctx, result, name, route, proof);
	// the chain so far
	result.rcode = NOERROR;
}

/**
 * HINFO "RFC8482" "" for ANY at a name Digby doesn't hold (section 6.6).
 * @param {object} ctx
 * @param {object} result
 * @param {string} name
 */
function hinfo(ctx, result, name) {
	add(result, "answers", Object.freeze([Object.freeze({ name, type: TYPE_HINFO, class: CLASS_IN, ttl: 3600, data: { data: HINFO_DATA } })]));
	result.rcode = NOERROR;
	result.limit = { kind: "answer", name };
}

/**
 * Add hosted records: from now on the answer holds data that isn't signed.
 * @param {object} result
 * @param {readonly object[]} records
 */
function addHosted(result, records) {
	result.ad = false;
	add(result, "answers", records);
}

/**
 * A negative answer from a hosted zone: its negative SOA in authority (RFC 2308 sections 2.1, 2.2, 3).
 * @param {object} result
 * @param {object} found
 * @param {number} rcode
 */
function negative(result, found, rcode) {
	result.ad = false;
	result.rcode = rcode;
	result.authorities = negativeOf(found);
	result.limit = { kind: rcode === NXDOMAIN ? "nxdomain" : "nodata", name: found.key };
}

/**
 * A negative answer that the zone gives as a whole, not from one of its nodes: its own NODATA for DS at its name, and the NXDOMAIN
 * of a built-in zone whose names don't exist.
 * @param {object} result
 * @param {object} found
 * @param {number} rcode
 */
function ownNegative(result, found, rcode) {
	result.zone = found.key;
	if (result.steps.length === 1) result.aa = true;
	negative(result, found, rcode);
}

/**
 * Whether the question's name sits at a zone's own name and asks for DS: the parent's side answers (section 6.9).
 * @param {object} ctx
 * @param {object} found
 * @param {string} name
 * @returns {boolean}
 */
const dsAtZone = (ctx, found, name) => ctx.type === TYPE_DS && found !== null && found.key === name;

/**
 * Where a DS question goes when it is asked above a zone (6.9, "the side above"): `{ route }` for the public side, the route of a
 * forward or stub zone this view may use, or null when there is nowhere to ask. A built-in zone may have our own root above it: where
 * that delegates a tree on the way to the name, the question goes to the delegation's servers, as for any name there. A listed name
 * without a public proof (`test.`, `local.`) is never asked about outside, nor through the root zone, which doesn't cover it. A name
 * on the way that our root has set aside gives nowhere to ask (CLDMV/digby#77): no DS, as for a stored zone there.
 * @param {object} ctx
 * @param {object} found - the zone at the name
 * @returns {{ route: object|null }|null}
 */
function sideAbove(ctx, found) {
	const parent = parentZone(ctx.index, found.key, ctx.lan);
	if ((parent === null || parent.key === ".") && reservedEntry(found.key)?.proof === false) return null;
	if (parent === null) return found.key === "." ? null : { route: null };
	if (parent.closed !== null || heldFor(parent, ctx.client)) return null;
	const kind = parent.snapshot.kind;
	if (found.builtin === true && isHosted(kind)) {
		const below = lookup(parent, nodesFor(parent, ctx.client), found.key, TYPE_DS);
		return below.kind === "cut" ? { route: delegationRoute(ctx.index, ctx.client, below.name, below.node) } : null;
	}
	return (kind === "forward" || kind === "stub") && viewMayUse(parent, ctx.client) ? { route: parent.route } : null;
}

/**
 * A route as it is handed to the resolver (E1). A forward or stub route says what the resolver may check above its zone:
 * `above: "signed"` when nothing of ours lies above it, and `"none"` otherwise. A delegation's parent is always a zone of ours, so
 * it is handed over as it is. Prepared routes are shared and frozen, so this is a new object; `id` is unchanged. For the engine, when it
 * makes a call: an answer from the cache needs no `above`.
 * @param {object} index
 * @param {object} client
 * @param {object|null} route - that of a `pending`
 * @returns {object|null}
 */
export function handedOut(index, client, route) {
	if (route === null || route.kind === "delegation") return route;
	const side = sideAbove({ index, client, lan: client.isLan }, { key: route.zone });
	return Object.freeze({ ...route, above: side !== null && side.route === null ? "signed" : "none" });
}

/**
 * A DS question at a zone's own name (section 6.9), in this order:
 *
 * 1. the next shorter visible zone is hosted and has a node with a delegation there, and the name isn't below another cut of that
 *    zone (it has no say there, RFC 1034 section 4.3.2 step 3b): its DS rrset, or NODATA with its SOA. SERVFAIL when that zone
 *    has set aside the NS, or the DS, at that very name (CLDMV/digby#77);
 * 2. the zone at the name is closed or held: SERVFAIL;
 * 3. the name is on the reserved list, DO is set, the client has recursion and RD: `pending` to the side above;
 * 4. the zone is hosted: NODATA with the zone's own SOA, AA=1, and nobody is asked;
 * 5. a stub or forward zone: section 5 step 4, its own route; `resume` looks at the reply.
 * @param {object} ctx
 * @param {object} result
 * @param {object} step
 * @param {object} found
 * @param {string} name
 */
function dsAtApex(ctx, result, step, found, name) {
	const { client, index } = ctx;
	// only a stored zone holds a delegation, so a built-in one between must not hide it
	const parent = parentZone(index, found.key, ctx.lan, { builtin: false });
	if (parent !== null && parent.closed === null && isHosted(parent.snapshot.kind)) {
		const nodes = nodesFor(parent, client);
		if (Object.hasOwn(nodes, name) && (nodes[name].delegation || nodes[name].aside?.below)) {
			const r = lookup(parent, nodes, name, TYPE_DS);
			const closed = r.kind === "aside" && r.name === name;
			// A walk that ended further up, at a cut or at a name set aside, leaves the parent no say here.
			if (closed || (r.kind !== "cut" && r.kind !== "aside")) {
				step.zone = parent.key;
				if (heldFor(parent, client)) {
					step.found = "held";
					return notReady(result);
				}
				result.zone = parent.key;
				if (closed) {
					step.found = "aside";
					return notReady(result);
				}
				const ds = rrsetOf(nodes[name], TYPE_DS);
				if (result.steps.length === 1) result.aa = true;
				if (ds !== undefined) {
					step.found = "data";
					addHosted(result, recordsOf(name, TYPE_DS, ds, true));
					result.limit = { kind: "answer", name: result.chain.name };
					return;
				}
				step.found = "nodata";
				return negative(result, parent, NOERROR);
			}
		}
	}
	if (found.closed === "failed" || heldFor(found, client)) {
		step.found = found.closed === null ? "held" : "closed";
		return notReady(result);
	}
	const kind = found.snapshot.kind;
	const hosted = isHosted(kind);
	const usable = hosted || viewMayUse(found, client);
	if (ctx.canAsk && ctx.dnssec && usable && hasProof(found.key)) {
		const above = sideAbove(ctx, found);
		if (above !== null) {
			step.found = "proof";
			return needResolver(ctx, result, name, above.route, true, hosted);
		}
	}
	if (hosted) {
		step.found = "nodata";
		step.zone = found.key;
		return ownNegative(result, found, NOERROR);
	}
	step.found = kind;
	return needResolver(ctx, result, name, found.route, usable);
}

/**
 * A node at a zone cut: a referral, or the resolver's job when the client has recursion and RD (section 6.5).
 * @param {object} ctx
 * @param {object} result
 * @param {object} step
 * @param {object} found
 * @param {object} nodes
 * @param {{ name: string, node: object }} cut
 * @param {string} name
 */
function atCut(ctx, result, step, found, nodes, cut, name) {
	const { client } = ctx;
	step.found = "cut";
	result.zone = found.key;
	if (ctx.type === TYPE_ANY && client.recursion === true) {
		// ANY below a cut with recursion is HINFO and asks nobody (6.6)
		return hinfo(ctx, result, name);
	}
	if (ctx.canAsk) {
		return ask(ctx, result, name, delegationRoute(ctx.index, client, cut.name, cut.node), false);
	}
	// A referral: the cut's NS rrset in authority, the glue the zone holds in additional, the DS rrset when DO is set.
	const ns = rrsetOf(cut.node, TYPE_NS);
	let authority = ns === undefined ? EMPTY : recordsOf(cut.name, TYPE_NS, ns, true);
	if (ctx.dnssec) {
		const ds = rrsetOf(cut.node, TYPE_DS);
		if (ds !== undefined) authority = authority.concat(recordsOf(cut.name, TYPE_DS, ds, true));
	}
	let glue = EMPTY;
	const seen = new Set();
	if (ns !== undefined) {
		for (const record of ns.records) {
			const target = fold(record.target);
			if (seen.has(target) || !Object.hasOwn(nodes, target)) continue;
			seen.add(target);
			const node = nodes[target];
			const a = rrsetOf(node, TYPE_A);
			if (a !== undefined) glue = glue.concat(recordsOf(target, TYPE_A, a, true));
			const aaaa = rrsetOf(node, TYPE_AAAA);
			if (aaaa !== undefined) glue = glue.concat(recordsOf(target, TYPE_AAAA, aaaa, true));
		}
	}
	result.ad = false;
	result.rcode = NOERROR;
	// RFC 1035 section 4.1.1: AA describes the first owner name in the answer, and a bare referral has none.
	if (isDirect(result)) result.aa = false;
	add(result, "authorities", authority);
	add(result, "additionals", glue);
	result.limit = { kind: "referral", name: found.key };
}

/**
 * ANY at a hosted name (section 6.6).
 * @param {object} ctx
 * @param {object} result
 * @param {object} found
 * @param {{ node: object, owner: string, wildcard: string|null }} r
 */
function anyAt(ctx, result, found, r) {
	const { node, owner } = r;
	const keep = r.wildcard === null;
	const types = Object.keys(node.rrsets);
	if (types.length === 0) return negative(result, found, NOERROR);
	const rrsetFor = (type) => (type === TYPE_SOA && keep && owner === found.key && found.soa !== null ? soaRrset(found) : node.rrsets[type]);
	let chosen;
	const cname = rrsetOf(node, TYPE_CNAME);
	if (cname !== undefined) chosen = [TYPE_CNAME];
	else if (TRANSPORTS[ctx.options.transport].minimal && ctx.options.minimal !== false) chosen = [Number(types[0])];
	else chosen = types.map(Number);
	const records = [];
	for (const type of chosen) records.push(...recordsOf(owner, type, rrsetFor(type), keep));
	addHosted(result, records);
	result.limit = { kind: "answer", name: r.wildcard ?? result.chain.name };
}

/**
 * One name in a hosted zone.
 * @param {object} ctx
 * @param {object} result
 * @param {object} step
 * @param {object} found
 * @param {string} name
 * @returns {string|null} the CNAME target to go on with, or null when the answer is done
 */
function atHosted(ctx, result, step, found, name) {
	const nodes = nodesFor(found, ctx.client);
	const r = lookup(found, nodes, name, ctx.type);
	step.found = r.kind;
	result.zone = found.key;
	const first = result.steps.length === 1;
	if (r.kind === "fault") {
		// a wildcard with NS: RFC 4592 section 4.2 leaves it undefined (digby#71 has the compiler refuse it)
		if (ctx.stats !== null) ctx.stats.fault++;
		fail(result, SERVFAIL, null);
		return null;
	}
	if (r.kind === "cut") {
		atCut(ctx, result, step, found, nodes, r, name);
		return null;
	}
	if (r.kind === "aside") {
		// A record set aside (CLDMV/digby#77): no reason is given, and a chain that ends here is SERVFAIL as a whole. Not a fault.
		notReady(result);
		return null;
	}
	if (first) result.aa = true;
	if (r.wildcard !== null) ctx.wild = true;
	// The rate limit names a wildcard answer by the wildcard, so random names under one zone share a bucket (6.4, 9.1).
	if (first && r.wildcard !== null) result.chain.name = r.wildcard;
	switch (r.kind) {
		case "data":
			addHosted(result, recordsOf(r.owner, ctx.type, r.rrset, r.wildcard === null));
			result.limit = { kind: "answer", name: r.wildcard ?? result.chain.name };
			return null;
		case "any":
			anyAt(ctx, result, found, r);
			return null;
		case "nodata":
			negative(result, found, NOERROR);
			return null;
		case "nxdomain":
			negative(result, found, NXDOMAIN);
			return null;
		default: {
			// a CNAME: add it and start again at zone selection with the folded target (RFC 1034 section 4.3.2 step 3a)
			addHosted(result, recordsOf(r.owner, TYPE_CNAME, r.rrset, r.wildcard === null));
			result.limit = { kind: "answer", name: result.chain.name };
			return follow(result, fold(r.rrset.records[0].target));
		}
	}
}

/**
 * Take one more link of a chain: a target seen before, or a 17th link, is SERVFAIL (RFC 1034 section 3.6.2).
 * @param {object} result
 * @param {string} target - folded
 * @returns {string|null} the target, or null after SERVFAIL
 */
function follow(result, target) {
	if (!linked(result.chain, target)) {
		fail(result, SERVFAIL, null);
		return null;
	}
	return target;
}

/**
 * Take one more link of a chain, to `target`: false, with nothing changed, for a 17th link or a name the chain has been at.
 * @param {{ links: number, seen: Set<string> }} chain
 * @param {string} target - folded
 * @returns {boolean}
 */
function linked(chain, target) {
	if (chain.links >= MAX_LINKS || chain.seen.has(target)) return false;
	chain.links++;
	chain.seen.add(target);
	return true;
}

/**
 * Where a record of the resolver leads the chain on from `name`: the folded target of a CNAME that `name` owns, else null.
 * @param {object} record
 * @param {string} name - folded
 * @returns {string|null}
 */
const linkFrom = (record, name) => (record.type === TYPE_CNAME && fold(record.name) === name ? fold(record.data.target) : null);

/**
 * Whether `name`, the last of a chain, is one that this client may not be told doesn't exist (section 6.8).
 * @param {object} index
 * @param {{ isLan: boolean }} client
 * @param {string} name - folded
 * @returns {boolean}
 */
const oursBelow = (index, client, name) => seen(index.above.get(name), client.isLan);

/**
 * Say that a result is a built-in zone's own answer, when the zone is one: the engine counts such replies.
 * @param {object} result
 * @param {object} zone - the zone that answered
 */
function markBuiltin(result, zone) {
	if (zone.builtin === true) result.builtin = true;
}

/**
 * Visit one name of a chain: zone selection and what the zone says (section 5 steps 2 to 7).
 * @param {object} ctx
 * @param {object} result
 * @param {string} name - folded
 */
function walk(ctx, result, name) {
	const { index, client } = ctx;
	for (;;) {
		const step = { name, found: "", zone: null };
		result.steps.push(step);
		const found = findZone(index, name, { lan: ctx.lan });
		let next = null;
		// A built-in zone stands in for the resolver: without recursion its names are like any that aren't ours.
		if (found === null || (found.builtin === true && client.recursion !== true)) {
			step.found = "outside";
			needResolver(ctx, result, name, null, true);
		} else {
			step.zone = found.key;
			if (found.denied === true) {
				// every name and every type, DS included
				step.found = "nxdomain";
				ownNegative(result, found, NXDOMAIN);
			} else if (dsAtZone(ctx, found, name)) {
				dsAtApex(ctx, result, step, found, name);
			} else if (found.closed !== null || heldFor(found, client)) {
				step.found = found.closed === null ? "held" : "closed";
				notReady(result);
			} else {
				const kind = found.snapshot.kind;
				if (kind === "forward" || kind === "stub") {
					step.found = kind;
					needResolver(ctx, result, name, found.route, viewMayUse(found, client));
				} else {
					next = atHosted(ctx, result, step, found, name);
				}
			}
		}
		// the end of this answer is a built-in zone's own: the engine counts such replies
		if (step.zone !== null && step.zone === found.key && result.pending === null) markBuiltin(result, found);
		if (next === null) return;
		name = next;
	}
}

/**
 * What a result's `keep` is (section 7.2, row 3.68): `fixed` when the answer holds a record of the type asked and no name in the chain
 * came from a wildcard, `volatile` for every other answer from the zones, null for what isn't stored.
 * @param {object} ctx
 * @param {object} result
 * @returns {"fixed"|"volatile"|null}
 */
function keepOf(ctx, result) {
	if (result.pending !== null || result.rcode === SERVFAIL || result.rcode === REFUSED || ctx.type === TYPE_ANY) return null;
	if (ctx.wild) return "volatile";
	for (const record of result.answers) if (record.type === ctx.type) return "fixed";
	return "volatile";
}

/**
 * Remove what can't be said about a name at or above a zone of ours (section 6.8): never NXDOMAIN for a name that is, or is above, a
 * zone this client may see. When the result would be NXDOMAIN and the last name in the chain is in `above` for this client, the rcode is
 * NOERROR: NODATA. The authority section holds the SOA that came with the denial and nothing else (an NSEC or NSEC3 would prove the
 * opposite, and its RRSIGs go with it), AD is 0, and `limit.kind` is `"nodata"`. A stale denial that becomes NODATA carries extended
 * error 3, not 19. Only denials change: data, REFUSED and SERVFAIL stay. This is the one place, and it runs last in `answer` and in
 * `resume`; only `brief` comes after it, and that changes TTLs alone.
 * @param {object} index
 * @param {{ isLan: boolean }} client
 * @param {object} result - changed in place
 * @returns {object} the same result
 */
export function settle(index, client, result) {
	if (result.pending !== null || result.rcode !== NXDOMAIN || result.steps.length === 0) return result;
	if (!oursBelow(index, client, result.steps[result.steps.length - 1].name)) return result;
	result.rcode = NOERROR;
	result.ad = false;
	result.authorities = result.authorities.filter((record) => record.type === TYPE_SOA);
	result.limit = { kind: "nodata", name: result.limit.name };
	if (result.error !== null && result.error.code === 19) result.error = extended(3);
	return result;
}

/** @returns {(record: object) => object} a record with a TTL of at most `ttl`: the record itself, or a new one */
const atMost = (ttl) => (record) => (record.ttl > ttl ? { ...record, ttl } : record);

/**
 * Whether a whole reply is about the names of a switched-off zone, so that every TTL in it is limited: a name of the chain is inside
 * one; DS is asked at a zone's own name, which the parent's side answers, and the name above is inside one; or it is an NXDOMAIN
 * for a name above one, which denies everything below too.
 * @param {object} index
 * @param {boolean} lan
 * @param {object} result
 * @param {number} type - the question's
 * @returns {boolean}
 */
function aboutDisabled(index, lan, result, type) {
	const { steps } = result;
	if (steps.some((step) => insideDisabled(index, step.name, { lan }))) return true;
	const last = steps[steps.length - 1].name;
	if (type === TYPE_DS && index.zones.has(last)) {
		const above = parentName(last);
		if (above !== null && insideDisabled(index, above, { lan })) return true;
	}
	return result.rcode === NXDOMAIN && seen(index.disabled.above.get(last), lan);
}

/** The type and owner of a record, an RRSIG under the type it covers: an rrset and its signatures have the same. */
const rrsetKey = (record) => `${record.type === TYPE_RRSIG ? record.data?.typeCovered : record.type} ${fold(record.name)}`;

/**
 * The rrsets of a reply that could be used to deny, or to lead away from, the names of a switched-off zone later on: every NSEC and
 * NSEC3 of a signer at or above one (RFC 8198), and a DNAME above one.
 * @param {object} index
 * @param {boolean} lan
 * @param {object} result
 * @returns {Set<string>} their {@link rrsetKey}
 */
function proofsAbout(index, lan, result) {
	const { at, above } = index.disabled;
	const keys = new Set();
	for (const records of [result.answers, result.authorities]) {
		for (const record of records) {
			const { type, data } = record;
			if (type !== TYPE_RRSIG || (data?.typeCovered !== TYPE_NSEC && data?.typeCovered !== TYPE_NSEC3) || typeof data.signerName !== "string") continue;
			const signer = fold(data.signerName);
			if (seen(at.get(signer), lan) || seen(above.get(signer), lan)) keys.add(rrsetKey(record));
		}
	}
	for (const record of result.answers) if (record.type === TYPE_DNAME && seen(above.get(fold(record.name)), lan)) keys.add(rrsetKey(record));
	return keys;
}

/**
 * The 60-second limit of a switched-off zone (section 6.10), so that a client finds the zone again soon after it is switched on.
 * It runs after `settle` and changes nothing but TTLs, and only for a client that may see the zone: for any other, a private zone
 * that is off has to look like one that is on. The records are shared with the zones and the cache, so it makes new ones. The SOA's
 * own TTL is lowered, never its MINIMUM, which its signature covers. With no zone switched off it returns at once.
 * @param {object} index
 * @param {{ isLan: boolean }} client
 * @param {object} result - changed in place
 * @param {number} type - the question's
 * @returns {object} the same result
 */
export function brief(index, client, result, type) {
	if (index.disabled.at.size === 0 || result.pending !== null) return result;
	const lan = client.isLan;
	const limit = atMost(BRIEF_TTL);
	if (aboutDisabled(index, lan, result, type)) {
		result.answers = result.answers.map(limit);
		result.authorities = result.authorities.map(limit);
		result.additionals = result.additionals.map(limit);
		return result;
	}
	const keys = proofsAbout(index, lan, result);
	if (keys.size > 0) {
		const some = (record) => (keys.has(rrsetKey(record)) ? limit(record) : record);
		result.answers = result.answers.map(some);
		result.authorities = result.authorities.map(some);
	}
	return result;
}

/**
 * The end of a call: what is left to say about a result that is done.
 * @param {object} ctx
 * @param {object} result
 * @returns {object}
 */
function finish(ctx, result) {
	if (result.pending === null) result.ad = false;
	result.source = result.zone !== null && result.rcode !== SERVFAIL && result.rcode !== REFUSED ? "zone" : "none";
	settle(ctx.index, ctx.client, result);
	brief(ctx.index, ctx.client, result, ctx.type);
	result.keep = keepOf(ctx, result);
	return result;
}

/**
 * The whole authoritative answer for one question (section 6.4). Recursion and DS are handled as the sections say; what the zones can't
 * say is left in `pending` for the resolver.
 * @param {{ zones: object }} generation - `zones` is the index
 * @param {{ view: string, recursion: boolean, internal: boolean, isLan: boolean }} client
 * @param {{ name: string, type: number, class: number }} question - the name folded
 * @param {{ transport: string, recurse: boolean, dnssec: { wanted: boolean, unchecked: boolean }, minimal: boolean, stats: object|null, failure?: number }} options
 * @returns {object} a result
 */
export function answer(generation, client, question, options) {
	const ctx = context(generation.zones, client, options, question.type, question.class);
	const result = begin(question.name);
	walk(ctx, result, question.name);
	return finish(ctx, result);
}

/**
 * A copy of a result that shares no list or counter with it, so a result held by a caller isn't changed.
 * @param {object} result
 * @returns {object}
 */
function copy(result) {
	return {
		...result,
		limit: { ...result.limit },
		chain: { links: result.chain.links, seen: new Set(result.chain.seen), name: result.chain.name },
		steps: result.steps.map((step) => ({ ...step })),
		pending: null
	};
}

/**
 * Whether a record is an RRSIG that covers a CNAME owned by one of these names.
 * @param {object} record
 * @param {Set<string>} owners
 * @returns {boolean}
 */
const coversCname = (record, owners) => record.type === TYPE_RRSIG && record.data?.typeCovered === TYPE_CNAME && owners.has(fold(record.name));

/**
 * The number of labels in a presentation name.
 * @param {string} name
 * @returns {number}
 */
function labelCount(name) {
	let count = 0;
	for (let i = 0; i < name.length; i++) {
		if (name[i] === "\\") i += /^[0-9]{3}/.test(name.slice(i + 1, i + 4)) ? 3 : 1;
		else if (name[i] === ".") count++;
	}
	return name === "." ? 0 : count;
}

/**
 * Whether every CNAME in a cut part can be checked on its own: each has an RRSIG that covers it, and none was made from a wildcard (its
 * RRSIG counts fewer labels than its owner has, RFC 4034 section 3.1.3). A server that made a CNAME from a DNAME leaves no RRSIG.
 * @param {object[]} cnames
 * @param {object[]} records - the part's answers
 * @returns {boolean}
 */
function checkable(cnames, records) {
	for (const cname of cnames) {
		const owner = fold(cname.name);
		const sig = records.find((record) => record.type === TYPE_RRSIG && record.data?.typeCovered === TYPE_CNAME && fold(record.name) === owner);
		if (sig === undefined) return false;
		if (sig.data.labels < labelCount(owner)) return false;
	}
	return true;
}

/**
 * A part with every TTL at most `ttl`.
 * @param {{ answers: object[], authorities: object[] }} part
 * @param {number} ttl
 * @returns {object}
 */
function capTtls(part, ttl) {
	const cap = atMost(ttl);
	return { ...part, answers: part.answers.map(cap), authorities: part.authorities.map(cap) };
}

/**
 * Whether a DS reply from a stub or forward zone shows that the zone is signed (section 6.9, step 5): NODATA with an RRSIG in the
 * authority section whose signer is the zone's own name.
 * @param {object} part
 * @param {string} zone
 * @returns {boolean}
 */
function showsSigned(part, zone) {
	if (part.rcode !== NOERROR || part.answers.some((record) => record.type === TYPE_DS)) return false;
	return part.authorities.some((record) => record.type === TYPE_RRSIG && typeof record.data?.signerName === "string" && fold(record.data.signerName) === zone);
}

/**
 * The limit of an answer that came from the resolver. A denial without a SOA is limited by the chain's name: the name asked for, or the wildcard it matched (6.4, 9.1).
 * @param {object} ctx
 * @param {object} result
 * @param {object} part
 * @returns {{ kind: string, name: string }}
 */
function limitOf(ctx, result, part) {
	const soa = part.authorities.find((record) => record.type === TYPE_SOA);
	if (part.rcode === NXDOMAIN) return { kind: "nxdomain", name: soa === undefined ? result.chain.name : fold(soa.name) };
	const has = part.answers.some((record) => (ctx.type === TYPE_ANY ? true : ctx.type === TYPE_CNAME ? record.type === TYPE_CNAME : record.type === ctx.type));
	if (has) return { kind: "answer", name: result.chain.name };
	return { kind: "nodata", name: soa === undefined ? result.chain.name : fold(soa.name) };
}

/**
 * Record that a name was visited: one step per name. A step for the same name as the last one (the pending name the resolver has now
 * answered) is changed, not repeated.
 * @param {object} result
 * @param {string} name
 * @param {string} found
 * @param {string|null} zone
 */
function visit(result, name, found, zone) {
	const last = result.steps[result.steps.length - 1];
	if (last !== undefined && last.name === name) {
		last.found = found;
		last.zone = zone;
	} else result.steps.push({ name, found, zone });
}

/**
 * Look at the zone of the pending name again before the resolver's part is used. The zone that is there now must not be
 * failed or held for this client. For the two DS questions that are asked of a route (the proof, and the second call above a stub or
 * forward zone) it must also still be the zone at that name, of the same kind: hosted for the proof, stub or forward for the second
 * call. Every other path checks only the first part: the engine gives `resume` the generation of the run that made `result` with
 * `answer`, after every wait a new one (S7b), so a zone that turned hidden or changed kind has been seen by that walk already.
 * @param {object} ctx
 * @param {object} out - changed to the failure when the check fails
 * @param {object} pending
 * @param {string} name - folded
 * @returns {{ zone: object|null }|null} the zone now, or null after a failure
 */
function recheck(ctx, out, pending, name) {
	const zone = findZone(ctx.index, name, { lan: ctx.lan });
	const dsAt = pending.proof === true || (pending.reply ?? null) !== null;
	if (dsAt && (zone === null || zone.key !== name)) {
		visit(out, name, "gone", null);
		fail(out, SERVFAIL, null);
		return null;
	}
	if (zone === null) return { zone };
	const kind = zone.closed === null ? zone.snapshot.kind : null;
	const hostedNow = isHosted(kind);
	if (zone.closed !== null || heldFor(zone, ctx.client) || (dsAt && (pending.proof ? !hostedNow : hostedNow))) {
		visit(out, name, zone.closed !== null ? "closed" : heldFor(zone, ctx.client) ? "held" : "changed", zone.key);
		notReady(out);
		return null;
	}
	return { zone };
}

/**
 * The resolver's part ends the answer: its rcode and authorities are used.
 * @param {object} ctx
 * @param {object} result
 * @param {object} part
 * @param {readonly object[]} records
 * @param {string} name - the last name
 */
function endWith(ctx, result, part, records, name) {
	add(result, "answers", records);
	result.rcode = part.rcode;
	result.authorities = part.authorities;
	result.additionals = EMPTY;
	result.ad = result.ad && part.authenticated === true;
	result.limit = limitOf(ctx, result, part);
	visit(result, name, "resolver", null);
	result.zone = null;
}

/**
 * Go on with the resolver's part of a chain (section 6.4). For a query of type CNAME or ANY the part always ends the answer. For every
 * other type the part is walked from the pending name: each CNAME adds a link and a visited name, under the limit and the loop check,
 * and each target is offered to `stops` with this query's own generation and type. The first that says yes cuts the part there: the
 * CNAMEs so far and the RRSIGs that cover them stay and the rest is dropped; the authority section goes with it. A cut part, or one with
 * a `next`, goes on with zone selection for that name, so the result may be `pending` again. Otherwise the part ends the answer. DS at
 * the top of a stub or forward zone may ask once more (6.9). Then `settle`, then `brief`.
 *
 * `part` is null when a call failed and `pending.proof` or `pending.reply` was set (6.9): the result is then what the last table of
 * 6.9 says, and the engine must not turn that failure into SERVFAIL.
 * @param {{ zones: object }} generation
 * @param {object} client
 * @param {object} result - a result with `pending`; not changed
 * @param {{ rcode: number, answers: object[], authorities: object[], authenticated: boolean, next: string|null }|null} part
 * @param {object} options - as for {@link answer}
 * @returns {object} a new result
 */
export function resume(generation, client, result, part, options) {
	const index = generation.zones;
	const pending = result.pending;
	const ctx = context(index, client, options, pending.question.type, pending.question.class);
	const out = copy(result);
	const name = fold(pending.question.name);
	const failure = options.failure ?? FAILURE_TTL;
	const reply = pending.reply ?? null;

	// the zone may have changed since the question was put: look at it again, whatever the part says
	const now = recheck(ctx, out, pending, name);
	if (now === null) return finishResume(ctx, out, "none");

	if (part === null) {
		if (pending.proof) {
			// the proof couldn't be fetched: the zone's own NODATA, with a short TTL, since the client keeps it
			const zone = now.zone;
			visit(out, name, "nodata", zone.key);
			out.zone = zone.key;
			markBuiltin(out, zone);
			out.rcode = NOERROR;
			out.ad = false;
			out.authorities = Object.freeze([{ ...zone.negative, ttl: Math.min(zone.negative.ttl, failure) }]);
			out.limit = { kind: "nodata", name: zone.key };
			return finishResume(ctx, out, "zone", true);
		}
		if (reply !== null) part = capTtls(reply, failure);
		else {
			fail(out, SERVFAIL, null);
			return finishResume(ctx, out, "none");
		}
	} else if (reply !== null && part.rcode === NXDOMAIN) {
		// the asked-again DS was denied: the first reply stands
		part = reply;
	} else if (ctx.type === TYPE_DS && reply === null && !pending.proof && ctx.dnssec) {
		// DS at the top of a stub or forward zone: a signed zone is asked again, above
		const zone = now.zone;
		if (zone !== null && zone.key === name && zone.route !== null && pending.route !== null && pending.route.id === zone.route.id && showsSigned(part, zone.key)) {
			const above = sideAbove(ctx, zone);
			if (above !== null) {
				out.pending = { question: { name, type: ctx.type, class: ctx.cls }, route: above.route, proof: false, reply: part };
				return out;
			}
		}
	}

	let end = name;
	if (followsNone(ctx.type)) {
		endWith(ctx, out, part, part.answers, name);
		return finishResume(ctx, out, "resolver");
	}
	// walk the part from the pending name
	let current = name;
	const links = [];
	const targets = [];
	let cutAt = null;
	for (const record of part.answers) {
		const target = linkFrom(record, current);
		if (target === null) continue;
		if (follow(out, target) === null) return finishResume(ctx, out, "none");
		links.push(record);
		targets.push(target);
		current = target;
		if (stops(index, target, { lan: ctx.lan, route: pending.route, type: ctx.type, stats: ctx.stats })) {
			cutAt = target;
			break;
		}
	}
	// the names the resolver gave, one step each; the name `walk` goes on with gets its own step there
	visit(out, name, "resolver", null);
	if (cutAt !== null) {
		for (const target of targets.slice(0, -1)) visit(out, target, "resolver", null);
		// the CNAMEs so far and the RRSIGs that cover them stay; the rest, and the authority section, are dropped
		const owners = new Set(links.map((record) => fold(record.name)));
		const kept = part.answers.filter((record) => links.includes(record) || coversCname(record, owners));
		add(out, "answers", kept);
		out.ad = out.ad && part.authenticated === true && checkable(links, part.answers);
		out.rcode = NOERROR;
		end = cutAt;
	} else if (part.next !== null && part.next !== undefined) {
		const next = fold(part.next);
		if (links.length === 0 || next !== current) {
			// a `next` the chain didn't reach would ask the same question again without a link counted, and so for ever
			if (ctx.stats !== null) ctx.stats.fault += 1;
			fail(out, SERVFAIL, null);
			return finishResume(ctx, out, "none");
		}
		for (const target of targets.slice(0, -1)) visit(out, target, "resolver", null);
		add(out, "answers", part.answers);
		out.ad = out.ad && part.authenticated === true;
		out.rcode = NOERROR;
		end = next;
	} else {
		for (const target of targets) visit(out, target, "resolver", null);
		endWith(ctx, out, part, part.answers, current);
		return finishResume(ctx, out, "resolver");
	}
	walk(ctx, out, end);
	return finishResume(ctx, out, HOSTED.has(out.steps[out.steps.length - 1].found) ? "zone" : "resolver");
}

/**
 * Whether the answer the resolver gave for the question's own name may be sent as it is stored: whether `resume` would send
 * it whole and unchanged. It changes and counts nothing itself. A "no" here only means that the answer is put together as
 * ever, so every case of doubt is a "no".
 * @param {{ zones: object }} generation - the one `first` was made with
 * @param {object} client
 * @param {object} first - what `answer` made, with `pending`
 * @param {{ rcode: number, answers: object[], next: string|null }} said - the resolver's answer
 * @param {(target: string) => boolean} stop - this query's `stops` for the pending route and type
 * @returns {boolean}
 */
export function whole(generation, client, first, said, stop) {
	const { pending, chain } = first;
	// an alias of ours in front, or a DS question whose answer is not this one alone (6.9)
	if (chain.links !== 0 || first.answers.length !== 0 || pending.proof || (pending.reply ?? null) !== null) return false;
	const { type } = pending.question;
	if (type === TYPE_DS && pending.route !== null) return false;
	if (said.rcode !== NOERROR && said.rcode !== NXDOMAIN) return false;
	if ((said.next ?? null) !== null) return false;
	if (briefs(generation.zones, client)) return false;
	let name = fold(pending.question.name);
	if (!followsNone(type)) {
		const walked = { links: 0, seen: new Set(chain.seen) };
		for (const record of said.answers) {
			const target = linkFrom(record, name);
			if (target === null) continue;
			if (!linked(walked, target) || stop(target)) return false;
			name = target;
		}
	}
	return !(said.rcode === NXDOMAIN && oursBelow(generation.zones, client, name));
}

/**
 * The end of `resume`: the source, then `settle` and `brief`. A result that goes on to `pending` isn't final.
 * @param {object} ctx
 * @param {object} result
 * @param {"zone"|"resolver"|"none"} source
 * @param {boolean} [hosted] - the answer is the zone's own
 * @returns {object}
 */
function finishResume(ctx, result, source, hosted = false) {
	result.source = result.rcode === SERVFAIL || result.rcode === REFUSED ? "none" : source;
	// AA describes the first owner name: a chain that began outside the zones doesn't get it from the zone that ended it
	if (hosted && result.chain.links === 0) result.aa = true;
	if (result.pending === null) {
		settle(ctx.index, ctx.client, result);
		brief(ctx.index, ctx.client, result, ctx.type);
	}
	result.keep = null;
	return result;
}
