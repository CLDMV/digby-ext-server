/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/engine-env.mjs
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
 * @fileoverview What the engine suites of slice S6 (CLDMV/digby#13) have in common: an engine over the real codec, a fake clock, a
 * seeded random source, a channel with no socket, and builders for queries and for the broken packets the rows send. The snapshots
 * are one object the test may change, which is how a swap is made.
 */

import { createClock } from "./clock.mjs";
import { wire } from "./codec.mjs";
import { seeded } from "./reply-fixtures.mjs";
import { classifier } from "./snapshots.mjs";
import { example } from "./s3-example.mjs";
import { indexOf } from "./s3-zones.mjs";
import { createTransport } from "./transport.mjs";

export { wire };

/** The result a client of the `lan` view gets from the classifier. */
export const LAN = Object.freeze({ view: "lan", recursion: true, internal: false, isLan: true });
/** A client outside the LAN, in the view `guest`, with no recursion. */
export const GUEST = Object.freeze({ view: "guest", recursion: false, internal: false, isLan: false });
/** A client in the `office` view: on the LAN, no recursion. */
export const OFFICE = Object.freeze({ view: "office", recursion: false, internal: false, isLan: true });
/** An internal view: exempt from rate limiting. */
export const CORE = Object.freeze({ view: "core", recursion: true, internal: true, isLan: true });

/**
 * A classifier that answers by the client's address.
 * @param {Record<string, object>} table - address to result
 * @param {object} [fallback]
 * @param {number} [version]
 * @returns {object}
 */
export function classifyBy(table, fallback = LAN, version = 1) {
	return Object.freeze({ version, classify: (address) => table[address] ?? fallback });
}

/** The default `to` of a query. */
export const TO = Object.freeze({ address: "10.0.10.11", port: 53 });

/** A message the codec can encode: a query with one question. */
export function message({ name = "www.example.com.", type = 1, cls = 1, id = 0x1234, rd = true, opcode = 0, edns = null, ad = false, cd = false, additionals = [] } = {}) {
	return { id, flags: { qr: false, opcode, rd, ad, cd }, rcode: 0, questions: [{ name, type, class: cls }], additionals, edns };
}

/** The EDNS part of a query. */
export function edns({ size = 1232, version = 0, dnssecOk = false, options = [] } = {}) {
	return { udpSize: size, version, dnssecOk, z: 0, options };
}

/** A client cookie option, with a server cookie when one is given. */
export const cookie = (client = new Uint8Array(8).fill(7), server = null) => ({ code: 10, client, server });

/** The octets of a query. */
export const bytesOf = (over) => wire.encode(message(over));

/** Append a TSIG record to the additional section of a query's octets (the codec has no encoder for TSIG). */
export function appendTsig(base) {
	const rdata = [11, 104, 109, 97, 99, 45, 115, 104, 97, 50, 53, 54, 0, 0, 0, 0, 0, 0, 1, 1, 44, 0, 0, 0, 7, 0, 0, 0, 0];
	const record = [3, 107, 101, 121, 0, 0, 250, 0, 255, 0, 0, 0, 0, 0, rdata.length, ...rdata];
	const out = new Uint8Array([...base, ...record]);
	const count = ((out[10] << 8) | out[11]) + 1;
	out[10] = count >>> 8;
	out[11] = count & 0xff;
	return out;
}

/** A query with a TSIG record last in the additional section. */
export const withTsig = (over = {}) => appendTsig(bytesOf(over));

/** The octets of a message with no question. */
export const noQuestion = ({ id = 0x1234, rd = true, opcode = 0, edns = null } = {}) => wire.encode({ id, flags: { qr: false, opcode, rd }, rcode: 0, questions: [], edns });

/** What a client can see of a decoded reply, without the parts a row doesn't look at. */
export function seen(r) {
	if (r === null) return null;
	return {
		rcode: r.rcode,
		aa: r.flags.aa,
		tc: r.flags.tc,
		rd: r.flags.rd,
		ra: r.flags.ra,
		ad: r.flags.ad,
		cd: r.flags.cd,
		questions: r.questions.map((q) => q.name),
		answers: r.answers.length,
		authorities: r.authorities.length,
		additionals: r.additionals.length,
		opt: r.edns === null || r.edns === undefined ? null : r.edns.options.map((o) => (o.code === 15 ? ["error", o.infoCode] : [o.code]))
	};
}

/**
 * An engine with a channel on each transport.
 * @param {object} [args]
 * @param {object[]} [args.zones] - snapshots for `indexOf`; the example zone by default
 * @param {object|null} [args.views] - the classifier snapshot, or null
 * @param {object|null} [args.index] - a ready index, instead of `zones`
 * @param {object} [args.policy]
 * @param {number} [args.seed]
 * @param {object} [args.misses]
 * @param {Function} [args.bodies] - a factory for the store of each generation
 * @param {object} [args.wire] - a wire surface to give the engine in place of the real one (a spy over it)
 * @param {object} [args.clock]
 * @returns {Promise<{ engine: object, clock: object, snap: { views: object|null, zones: object|null }, transport: object, udp: Function, tcp: Function, counters: () => object, seeded: Function }>}
 */
export async function makeEnv({ zones = [example()], views = classifier(), index, policy, seed = 1, misses, bodies, clock = createClock(), wire: use = wire } = {}) {
	const snap = { views, zones: index === undefined ? indexOf(zones) : index };
	const random = seeded(seed);
	// loaded here, so a missing engine fails each row on its own
	const { createEngine } = await import("../../src/lib/engine/engine.mjs");
	const engine = createEngine({
		wire: use,
		snapshots: () => snap,
		clock,
		random: (n) => Uint8Array.from({ length: n }, () => Math.floor(random() * 256)),
		policy,
		misses,
		bodies
	});
	const transport = createTransport(engine);
	return { engine, clock, snap, transport, udp: (listener = "lan") => transport.udp({ listener }), tcp: (listener = "lan") => transport.tcp({ listener }), counters: () => engine.status().counters, seeded };
}

/** Every source address of `10.0.10.x`. */
export const from = (last = 50, port = 40000) => ({ address: `10.0.10.${last}`, port });
