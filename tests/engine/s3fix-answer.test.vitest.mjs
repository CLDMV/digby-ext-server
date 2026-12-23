/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3fix-answer.test.vitest.mjs
 *	@Date: 2026-12-23T11:46:03-08:00 (1798055163)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T11:46:03-08:00 (1798055163)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview Follow-up rows for the review of engine S3 (CLDMV/digby#13), the part that `answer` carries: M2 (the limit name of an
 * alias made from a wildcard), L3 (DS at a cut that is itself below a cut) and L7 (DS at a held zone, and the side above a held parent).
 */

import { describe, expect, it } from "vitest";
import { answer } from "../../src/lib/engine/answer.mjs";
import { T, alias, client, cut, ent, heldIndex, host, hosted, indexOf, lines, options, outside, routed } from "../helpers/s3-zones.mjs";

const ask = (index, name, type = T.A, { who = client(), over = {} } = {}) => answer({ zones: index }, who, { name, type, class: 1 }, options({ recurse: false, ...over }));
const signed = { who: client({ recursion: true }), over: { recurse: true, dnssec: { wanted: true, unchecked: false } } };
const code = (r) => `${r.rcode}${r.error === null ? "" : `/${r.error.code}`}`;

describe("M2 the limit name of an alias made from a wildcard is the wildcard's name", () => {
	const index = indexOf([
		hosted("example.com.", {
			"apps.example.com.": ent(),
			"*.apps.example.com.": alias("www.example.com."),
			"www.example.com.": host("10.0.10.5"),
			"out.example.com.": ent(),
			"*.out.example.com.": alias("www.example.net."),
			"plain.example.com.": alias("www.example.com.")
		})
	]);
	for (const n of ["r1", "r2", "r3"]) {
		it(`${n}.apps.example.com. A, the alias ends in hosted data: one bucket for every random name`, () => {
			expect(ask(index, `${n}.apps.example.com.`, T.A).limit).toEqual({ kind: "answer", name: "*.apps.example.com." });
		});
	}
	it("r1.out.example.com. A, the chain so far without recursion: the wildcard's name", () => {
		expect(ask(index, "r1.out.example.com.", T.A).limit).toEqual({ kind: "answer", name: "*.out.example.com." });
	});
	it("an alias that isn't from a wildcard keeps the name asked for", () => {
		expect(ask(index, "plain.example.com.", T.A).limit).toEqual({ kind: "answer", name: "plain.example.com." });
	});
});

describe("L3 DS at a cut that is itself below a cut", () => {
	const nested = () => indexOf([hosted("example.com.", { "home.example.com.": cut("ns.example.net."), "lan.home.example.com.": cut("ns.example.org.") }), hosted("lan.home.example.com.", {})]);
	it("the outer zone has no say below its own cut: the child's own NODATA, with the child's SOA", () => {
		const r = ask(nested(), "lan.home.example.com.", T.DS);
		expect([r.rcode, r.aa, r.answers, lines(r.authorities).map((l) => l.split(" ")[0]), r.limit]).toEqual([0, true, [], ["lan.home.example.com."], { kind: "nodata", name: "lan.home.example.com." }]);
	});
	it("with one cut only, the parent still answers (3.20)", () => {
		const index = indexOf([hosted("example.com.", { "lan.example.com.": cut("ns.example.org.") }), hosted("lan.example.com.", {})]);
		const r = ask(index, "lan.example.com.", T.DS);
		expect(lines(r.authorities).map((l) => l.split(" ")[0])).toEqual(["example.com."]);
	});
});

describe("L7 DS at a held zone", () => {
	const Z = "sub.example.com.";
	const zoneHeld = (hidden, everyone) => heldIndex(indexOf([hosted("example.com.", {}), hosted(Z, {}, { hidden })]), [{ zone: Z, everyone }], 1);
	const parentHeld = (everyone) => heldIndex(indexOf([hosted("example.com.", { [Z]: cut("ns.sub.example.com.") }), hosted(Z, {})]), [{ zone: "example.com.", everyone }], 1);
	const cells = (index) => ({ lan: code(ask(index, Z, T.DS)), outside: code(ask(index, Z, T.DS, { who: outside() })) });
	it('the zone held for "all", visible: SERVFAIL error 14 for both clients', () => expect(cells(zoneHeld(false, true))).toEqual({ lan: "2/14", outside: "2/14" }));
	it('the zone held for "outside", visible: NODATA for the LAN client, SERVFAIL error 14 outside', () => expect(cells(zoneHeld(false, false))).toEqual({ lan: "0", outside: "2/14" }));
	it('the zone held for "all", hidden: SERVFAIL for the LAN client, no zone for the one outside', () => expect(cells(zoneHeld(true, true))).toEqual({ lan: "2/14", outside: "3" }));
	it('the zone held for "outside", hidden: NODATA for the LAN client, no zone for the one outside', () => expect(cells(zoneHeld(true, false))).toEqual({ lan: "0", outside: "3" }));
	it('the parent, which has the cut, held for "all": SERVFAIL error 14 for both clients', () => expect(cells(parentHeld(true))).toEqual({ lan: "2/14", outside: "2/14" }));
	it('the parent held for "outside": its NODATA for the LAN client, SERVFAIL error 14 outside', () => expect(cells(parentHeld(false))).toEqual({ lan: "0", outside: "2/14" }));
	it("a held parent that is a forward zone is no side above: the zone's own NODATA, nobody asked", () => {
		const make = (held) => {
			const index = indexOf([routed("in-addr.arpa.", "forward"), hosted("10.in-addr.arpa.", {})]);
			return held ? heldIndex(index, [{ zone: "in-addr.arpa.", everyone: true }], 1) : index;
		};
		const free = ask(make(false), "10.in-addr.arpa.", T.DS, signed);
		expect([free.pending === null ? null : free.pending.proof, free.pending?.route?.kind]).toEqual([true, "forward"]);
		const held = ask(make(true), "10.in-addr.arpa.", T.DS, signed);
		expect([held.rcode, held.aa, held.pending, lines(held.authorities).map((l) => l.split(" ")[0])]).toEqual([0, true, null, ["10.in-addr.arpa."]]);
	});
});
