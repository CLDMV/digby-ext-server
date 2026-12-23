/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s3-zones.mjs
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
 * @fileoverview Builders for the S3 suites (CLDMV/digby#13, slice S3): hand-written zone nodes, indexes, clients, options, and a text
 * form of records so that an expectation reads like a zone file. Imports the index builder and nothing of the lookup or the answer, so a
 * suite that uses it checks them against what it wrote.
 */

import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { withHolds } from "../../src/lib/engine/holds.mjs";
import { container, deepFreeze, zone } from "./snapshots.mjs";
import { zeroStats } from "./reply-fixtures.mjs";

export const T = Object.freeze({ A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, HINFO: 13, MX: 15, TXT: 16, AAAA: 28, DS: 43, RRSIG: 46, NSEC: 47, ANY: 255 });
const NAMES = Object.fromEntries(Object.entries(T).map(([name, number]) => [number, name]));

/** An rrset for a node: `rr(T.A, 3600, { address: "10.0.10.20" })`. */
export const rr = (type, ttl, ...records) => [type, { ttl, records }];
/** A node: records as `rr(...)` pairs, with the flags a compiled node has. */
export function node(...rrsets) {
	return { ent: false, delegation: false, glue: false, rrsets: Object.fromEntries(rrsets) };
}
/** An empty non-terminal. */
export const ent = () => ({ ent: true, delegation: false, glue: false, rrsets: {} });
/** A zone cut: a node with an NS rrset and `delegation`. Glue addresses are other nodes marked `glue`. */
export const cut = (...targets) => ({ ent: false, delegation: true, glue: false, rrsets: { 2: { ttl: 3600, records: targets.map((target) => ({ target })) } } });
/** A node below a cut. */
export const glue = (...rrsets) => ({ ent: false, delegation: false, glue: true, rrsets: Object.fromEntries(rrsets) });
/** A node that holds A records. */
export const host = (...addresses) => node(rr(T.A, 3600, ...addresses.map((address) => ({ address }))));
/** A node that is an alias. */
export const alias = (target, ttl = 3600) => node(rr(T.CNAME, ttl, { target }));

/**
 * A frozen primary zone snapshot with the nodes given, and more variants when `variants` names them.
 * @param {string} name
 * @param {object} nodes - whole nodes by folded name
 * @param {object} [options]
 * @param {object} [options.variants] - `{ lan: { nodes }, … }`: other variants, by view name
 * @param {object|true|null} [options.stripped] - the stripped copies, as `zone()` takes them
 * @param {boolean} [options.hidden]
 * @param {number} [options.ttl]
 * @param {number} [options.minimum]
 * @param {number} [options.serial]
 * @returns {object}
 */
export function hosted(name, nodes = {}, { variants = {}, stripped = null, hidden = false, ttl = 3600, minimum = 300, serial = 7 } = {}) {
	const base = zone({ name, nodes, hidden, ttl, minimum, serial, rdataSerial: 1, stripped });
	if (Object.keys(variants).length === 0) return base;
	const all = base.variants.all.nodes;
	const more = Object.fromEntries(Object.entries(variants).map(([view, v]) => [view, { nodes: { ...all, ...v.nodes } }]));
	return deepFreeze({ ...base, variants: { ...base.variants, ...more } });
}

/** A forward or stub zone snapshot. */
export const routed = (name, kind = "forward", { views = "*", to = ["10.0.10.1"], hidden = false, fingerprint = "a".repeat(64) } = {}) => zone({ name, kind, views, to, hidden, fingerprint });

/**
 * The index of some snapshots. `failed` and `disabled` are lists of `{ zone, hidden }`.
 * @param {object[]} snapshots
 * @param {object} [lists]
 * @returns {object}
 */
export function indexOf(snapshots, { failed = [], disabled = [], older = [] } = {}) {
	return buildIndex(container({ zones: snapshots, failed, disabled, older }));
}

/** An index with holds: `holds` is `{ zone, everyone }` items. */
export const heldIndex = (index, holds, strict = 1) => withHolds(index, holds, strict);

/** A client as the classifier answers it. */
export const client = (over = {}) => ({ view: "lan", recursion: false, internal: false, isLan: true, address: "10.0.10.50", ...over });
/** A client outside the LAN. */
export const outside = (over = {}) => client({ view: "guest", isLan: false, ...over });

/** The options of `answer`. */
export const options = (over = {}) => ({ transport: "udp", recurse: true, dnssec: { wanted: false, unchecked: false }, minimal: true, stats: zeroStats(), ...over });

/**
 * A resolver's answer, in the shape of 3.3.
 * @param {object} part
 * @returns {object}
 */
export const part = ({ rcode = 0, answers = [], authorities = [], authenticated = false, next = null } = {}) => ({ rcode, answers, authorities, authenticated, next });

/** A codec record. */
export const record = (name, type, data, ttl = 300) => ({ name, type, class: 1, ttl, data });
export const recA = (name, address, ttl = 300) => record(name, T.A, { address }, ttl);
export const recCname = (name, target, ttl = 300) => record(name, T.CNAME, { target }, ttl);
export const recSoa = (name, ttl = 300) =>
	record(name, T.SOA, { mname: `ns1.${name}`, rname: `host.${name}`, serial: 1, refresh: 7200, retry: 900, expire: 1209600, minimum: 300 }, ttl);
export const recSig = (name, covered, signer, { labels = null, ttl = 300 } = {}) =>
	record(name, T.RRSIG, { typeCovered: covered, algorithm: 13, labels: labels ?? name.split(".").filter((x) => x !== "" && x !== "*").length, originalTtl: ttl, expiration: 2000000000, inception: 1000000000, keyTag: 1, signerName: signer, signature: new Uint8Array([1, 2, 3]) }, ttl);
export const recNsec = (name, next, types = [1], ttl = 300) => record(name, T.NSEC, { next, types }, ttl);

/** One record as a line of text: `www.example.com. 3600 A 10.0.10.20`. */
export function line(r) {
	const d = r.data;
	let text;
	if (r.type === T.A || r.type === T.AAAA) text = d.address;
	else if (r.type === T.NS || r.type === T.CNAME || r.type === T.PTR) text = d.target;
	else if (r.type === T.SOA) text = `${d.mname} serial ${d.serial} minimum ${d.minimum}`;
	else if (r.type === T.RRSIG) text = `${NAMES[d.typeCovered] ?? d.typeCovered} ${d.signerName}`;
	else if (r.type === T.NSEC) text = d.next;
	else if (r.type === T.DS) text = `${d.keyTag}`;
	else if (r.type === T.HINFO) text = Buffer.from(d.data).toString("latin1").replace(/[^\x20-\x7e]/g, "|");
	else text = JSON.stringify(d);
	return `${r.name} ${r.ttl} ${NAMES[r.type] ?? r.type} ${text}`;
}
/** A section as lines. */
export const lines = (records) => records.map(line);
