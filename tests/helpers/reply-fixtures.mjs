/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/reply-fixtures.mjs
 *	@Date: 2026-12-22T23:00:00-08:00 (1797922800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:00-08:00 (1797922800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Shared builders for the S2 engine suites: the engine counters literal, queries,
 * results and a seeded random source. Imports the real codec helper, so every suite using it runs against the real wire.
 */

import { wire } from "./codec.mjs";

export const TYPE = wire.constants.type();
export const CLASS = wire.constants.class();

/** The engine counters, written out. */
export function zeroStats() {
	return {
		queries: { udp: 0, tcp: 0 },
		replies: { udp: 0, tcp: 0 },
		rcode: {},
		source: { zone: 0, cache: 0, stale: 0, resolver: 0, none: 0 },
		dropped: { malformed: 0, response: 0, limited: 0, send: 0 },
		truncated: { size: 0, limited: 0 },
		cookie: { valid: 0, invalid: 0, none: 0 },
		pending: { now: 0, refused: 0 },
		prefetch: { started: 0, failed: 0, skipped: 0 },
		bodies: { hit: 0, miss: 0 },
		oversize: 0,
		fault: 0
	};
}

/** A query as the codec encodes it. */
export function makeQuery({ name = "www.example.com.", type = TYPE.A, id = 0x1234, rd = true, opcode = 0, edns = null } = {}) {
	return wire.encode({
		id,
		flags: { qr: false, opcode, rd },
		rcode: 0,
		questions: [{ name, type, class: CLASS.IN }],
		edns
	});
}

/** An A record. */
export function a(name, address, ttl = 300) {
	return { name, type: TYPE.A, class: CLASS.IN, ttl, data: { address } };
}

/** An SOA record. */
export function soa(name, ttl = 300) {
	return {
		name,
		type: TYPE.SOA,
		class: CLASS.IN,
		ttl,
		data: { mname: "ns1.example.com.", rname: "hostmaster.example.com.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum: 300 }
	};
}

/** A result as the zone lookup hands it over. */
export function makeResult(over = {}) {
	return {
		rcode: 0,
		aa: true,
		ad: false,
		answers: [],
		authorities: [],
		additionals: [],
		error: null,
		limit: { kind: "answer", name: "www.example.com." },
		keep: "fixed",
		source: "zone",
		pending: null,
		chain: { links: 0, seen: new Set() },
		zone: "example.com.",
		steps: [],
		...over
	};
}

/** A small seeded generator (mulberry32), so the random rows are reproducible. */
export function seeded(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Read a 32-bit value at an offset. */
export function u32(bytes, at) {
	return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}
