/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/stats.test.vitest.mjs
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
 * @fileoverview The counters (CLDMV/digby#13 slice S4, row 4.16).
 */

import { describe, expect, it } from "vitest";
import { copyStats, createStats } from "../../src/lib/engine/stats.mjs";

const LITERAL = {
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

/** Every object inside, at any depth. */
const objects = (value) => Object.values(value).flatMap((inner) => (inner !== null && typeof inner === "object" ? [inner, ...objects(inner)] : []));

describe("createStats and copyStats (row 4.16)", () => {
	it("starts as the literal of section 9.3", () => {
		expect(createStats()).toEqual(LITERAL);
	});

	it("gives each call its own objects", () => {
		const one = createStats();
		const two = createStats();
		one.queries.udp++;
		one.rcode["0"] = 3;
		expect(two).toEqual(LITERAL);
	});

	it("copies without sharing any object with the counters", () => {
		const stats = createStats();
		stats.queries.udp = 4;
		stats.rcode["0"] = 2;
		stats.rcode["3"] = 1;
		stats.fault = 7;
		const copy = copyStats(stats);
		expect(copy).toEqual(stats);
		expect(copy).not.toBe(stats);
		const original = new Set(objects(stats));
		for (const inner of objects(copy)) expect(original.has(inner)).toBe(false);
		copy.queries.udp = 99;
		copy.rcode["0"] = 99;
		expect(stats.queries.udp).toBe(4);
		expect(stats.rcode["0"]).toBe(2);
		stats.rcode["5"] = 1;
		expect(copy.rcode["5"]).toBeUndefined();
	});
});
