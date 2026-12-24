/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7a-texts.test.vitest.mjs
 *	@Date: 2026-12-24T08:00:00-08:00 (1798128000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T08:00:00-08:00 (1798128000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row 7.60 of CLDMV/digby#13, slice S7a, the table itself: one table from extended error code to text, `extended.mjs`
 * (design section 5), and the words `answer.mjs` and `zone.mjs` take from it. The rows that send each code through the engine are in
 * `s7a-keeps.test.vitest.mjs`. The stale cases of 7.60 (a stale NXDOMAIN sent as such, cut at a hosted name and changed to NODATA, a
 * stale CNAME into a hosted zone's NXDOMAIN) need stale answers from the misses and wait for S7b.
 */

import { describe, expect, it } from "vitest";
import { answer, settle } from "../../src/lib/engine/answer.mjs";
import { T, client, hosted, indexOf, options } from "../helpers/s3-zones.mjs";
import { EXTENDED_TEXT, extended, extendedText } from "../../src/lib/engine/extended.mjs";
import { disabledAnswer } from "../../src/lib/engine/zone.mjs";

const TABLE = { 3: "Stale Answer", 6: "DNSSEC Bogus", 14: "Not Ready", 19: "Stale NXDOMAIN Answer", 22: "No Reachable Authority", 23: "Network Error" };

describe("7.60 the table from extended error code to text", () => {
	it("the table is RFC 8914's names for the six codes the engine sends, nothing else, and frozen", () => {
		expect({ ...EXTENDED_TEXT }).toEqual(TABLE);
		expect(Object.isFrozen(EXTENDED_TEXT)).toBe(true);
		expect(Object.keys(TABLE).map((code) => extendedText(Number(code)))).toEqual(Object.values(TABLE));
		for (const code of [0, 99, Number.NaN, "toString", "constructor"]) expect(extendedText(code)).toBeNull();
		expect(extended(3)).toEqual({ code: 3, text: "Stale Answer" });
		expect(extended(3)).not.toBe(extended(3));
	});

	it("answer.mjs and zone.mjs give the words they gave before", () => {
		expect(disabledAnswer()).toEqual({ rcode: 2, error: { code: 14, text: "Not Ready" } });
	});


	it("a failed zone is SERVFAIL with extended error 14 and the table's words, from answer.mjs", () => {
		const index = indexOf([hosted("example.com.", {})], { failed: [{ zone: "bad.example.com.", hidden: false }] });
		const r = answer({ zones: index }, client(), { name: "x.bad.example.com.", type: T.A, class: 1 }, options({ recurse: false }));
		expect([r.rcode, r.error]).toEqual([2, { code: 14, text: "Not Ready" }]);
	});

	it("a stale denial that becomes NODATA carries extended error 3 with the table's words, from answer.mjs", () => {
		const index = indexOf([hosted("example.com.", {}), hosted("lan.home.example.com.", {})]);
		const asked = answer({ zones: index }, client(), { name: "other.example.com.", type: T.A, class: 1 }, options({ recurse: false }));
		const denied = { ...asked, steps: [{ name: "home.example.com.", found: "resolver", zone: null }], error: { code: 19, text: "Stale NXDOMAIN Answer" }, ad: true };
		expect(settle(index, client(), denied).error).toEqual({ code: 3, text: "Stale Answer" });
	});
});
