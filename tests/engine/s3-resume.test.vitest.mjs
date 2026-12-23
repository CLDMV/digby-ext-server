/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-resume.test.vitest.mjs
 *	@Date: 2026-12-23T10:28:50-08:00 (1798050530)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:28:50-08:00 (1798050530)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview The resolver's part of an answer, DS and the names that must not be denied (CLDMV/digby#13 slice S3): `resume` and the DS
 * rules of DESIGN 6.4, 6.8 and 6.9. Rows 3.36 to 3.39, 3.43, 3.45 to 3.52, 3.54, 3.57 and 3.58.
 */

import { describe, expect, it } from "vitest";
import { answer, resume, settle } from "../../src/lib/engine/answer.mjs";
import { T, alias, client, cut, host, hosted, indexOf, lines, options, outside, part, record, recA, recCname, recNsec, recSig, recSoa, routed } from "../helpers/s3-zones.mjs";

const gen = (index) => ({ zones: index });
const ask = (index, name, type = T.A, { who = client(), over = {} } = {}) => answer(gen(index), who, { name, type, class: 1 }, options({ recurse: false, ...over }));
const asking = { who: client({ recursion: true }), over: { recurse: true } };
const signed = { who: client({ recursion: true }), over: { recurse: true, dnssec: { wanted: true, unchecked: false } } };
const again = (index, who, result, p, over = {}) => resume(gen(index), who, result, p, options({ recurse: true, ...over }));
const SOA = (zone) => `${zone} 300 SOA ns1.${zone} serial 7 minimum 300`;
const brief = (r) => ({ rcode: r.rcode, aa: r.aa, ad: r.ad, answers: lines(r.answers), authorities: lines(r.authorities), pending: r.pending === null ? null : r.pending.question.name });
const withKind = (r) => ({ ...brief(r), limit: r.limit.kind });

describe("3.36 the examples at the end of DESIGN 6.4", () => {
	const index = indexOf([hosted("lan.example.com.", { "host.lan.example.com.": host("10.0.10.20"), "a.lan.example.com.": alias("b.example.net.") }, { hidden: true }), routed("corp.example.com.", "forward")]);
	it("a CNAME from outside into the private zone: the CNAME, then the hosted A, AA=0, nothing asked about host.lan", () => {
		const first = ask(index, "www.example.net.", T.A, asking);
		expect(first.pending.route).toBeNull();
		const done = again(index, asking.who, first, part({ answers: [recCname("www.example.net.", "host.lan.example.com.")] }));
		expect(brief(done)).toEqual({ rcode: 0, aa: false, ad: false, answers: ["www.example.net. 300 CNAME host.lan.example.com.", "host.lan.example.com. 3600 A 10.0.10.20"], authorities: [], pending: null });
		expect(done.source).toBe("zone");
	});
	it("the same for a client outside the LAN: the zone is hidden, so the public answer is sent", () => {
		const who = outside({ recursion: true });
		const first = ask(index, "www.example.net.", T.A, { who, over: { recurse: true } });
		const done = again(index, who, first, part({ answers: [recCname("www.example.net.", "host.lan.example.com."), recA("host.lan.example.com.", "203.0.113.9")] }));
		expect(lines(done.answers)).toEqual(["www.example.net. 300 CNAME host.lan.example.com.", "host.lan.example.com. 300 A 203.0.113.9"]);
		expect(done.source).toBe("resolver");
	});
	it("host.lan missing from the zone: NXDOMAIN with the CNAME and the SOA of lan.example.com.", () => {
		const first = ask(index, "www.example.net.", T.A, asking);
		const done = again(index, asking.who, first, part({ answers: [recCname("www.example.net.", "missing.lan.example.com.")] }));
		expect(brief(done)).toMatchObject({ rcode: 3, aa: false, answers: ["www.example.net. 300 CNAME missing.lan.example.com."], authorities: [SOA("lan.example.com.")] });
	});
	it("outside: app CNAME app.corp.example.com. gives the CNAME, then the forwarder's answer, in two calls", () => {
		const first = ask(index, "app.example.net.", T.A, asking);
		const second = again(index, asking.who, first, part({ answers: [recCname("app.example.net.", "app.corp.example.com.")] }));
		expect(second.pending).toMatchObject({ question: { name: "app.corp.example.com." }, route: { kind: "forward", zone: "corp.example.com." } });
		expect(lines(second.answers)).toEqual(["app.example.net. 300 CNAME app.corp.example.com."]);
		const done = again(index, asking.who, second, part({ answers: [recA("app.corp.example.com.", "10.0.10.80")] }));
		expect(brief(done)).toMatchObject({ rcode: 0, aa: false, answers: ["app.example.net. 300 CNAME app.corp.example.com.", "app.corp.example.com. 300 A 10.0.10.80"], pending: null });
	});
	it("a loop through the resolver is SERVFAIL: a.lan.example.com. was seen before", () => {
		const first = ask(index, "a.lan.example.com.", T.A, asking);
		expect(first.pending.question.name).toBe("b.example.net.");
		const done = again(index, asking.who, first, part({ answers: [recCname("b.example.net.", "a.lan.example.com.")] }));
		expect([done.rcode, done.answers, done.chain.links]).toEqual([2, [], 1]);
	});
	it("resume doesn't change the result it was given", () => {
		const first = ask(index, "www.example.net.", T.A, asking);
		const before = JSON.stringify([first.answers, first.authorities, first.pending, [...first.chain.seen], first.chain.links, first.steps]);
		again(index, asking.who, first, part({ answers: [recCname("www.example.net.", "host.lan.example.com.")] }));
		expect(JSON.stringify([first.answers, first.authorities, first.pending, [...first.chain.seen], first.chain.links, first.steps])).toBe(before);
		expect(first.pending).not.toBeNull();
	});
});

describe("3.37 a complete chain whose second target is now hosted", () => {
	it("is cut there, the hosted answer is used, and the rest is dropped", () => {
		const index = indexOf([hosted("example.com.", { "www.example.com.": host("10.0.10.20") })]);
		const first = ask(index, "a.example.net.", T.A, asking);
		const done = again(index, asking.who, first, part({ answers: [recCname("a.example.net.", "b.example.net."), recCname("b.example.net.", "www.example.com."), recA("www.example.com.", "203.0.113.9")] }));
		expect(lines(done.answers)).toEqual(["a.example.net. 300 CNAME b.example.net.", "b.example.net. 300 CNAME www.example.com.", "www.example.com. 3600 A 10.0.10.20"]);
		expect(done.chain.links).toBe(2);
	});
});

describe("3.38 next in a zone that has since gone", () => {
	it("is pending for it with route null", () => {
		const index = indexOf([hosted("example.com.", {})]);
		const first = ask(index, "a.example.net.", T.A, asking);
		const done = again(index, asking.who, first, part({ answers: [recCname("a.example.net.", "b.example.org.")], next: "b.example.org." }));
		expect(done.pending).toEqual({ question: { name: "b.example.org.", type: T.A, class: 1 }, route: null, proof: false, reply: null });
	});
});

describe("3.39 AD over several parts", () => {
	const index = indexOf([routed("corp.example.org.", "forward"), hosted("example.com.", { "out.example.com.": alias("x.corp.example.org.") })]);
	const sig = (name, labels) => recSig(name, T.CNAME, "example.net.", { labels });
	const chain = (first, second) => {
		const r1 = ask(index, "a.example.net.", T.A, asking);
		const mid = again(index, asking.who, r1, part({ answers: [recCname("a.example.net.", "x.corp.example.org."), sig("a.example.net.")], authenticated: first }));
		expect(mid.pending.route.kind).toBe("forward");
		return again(index, asking.who, mid, part({ answers: [recA("x.corp.example.org.", "10.0.10.80")], authenticated: second }));
	};
	it("two parts, both authenticated: 1", () => expect(chain(true, true).ad).toBe(true));
	it("one of them not: 0", () => {
		expect(chain(true, false).ad).toBe(false);
		expect(chain(false, true).ad).toBe(false);
	});
	it("one part and a hosted record: 0", () => {
		const r1 = ask(index, "out.example.com.", T.A, asking);
		expect(r1.ad).toBe(false);
		const done = again(index, asking.who, r1, part({ answers: [recA("x.corp.example.org.", "10.0.10.80")], authenticated: true }));
		expect(done.ad).toBe(false);
	});
});

describe("3.43 a signed part cut by resume, DO set", () => {
	const index = indexOf([routed("corp.example.org.", "forward")]);
	const cutAt = (answers) => {
		const first = ask(index, "a.example.net.", T.A, signed);
		return again(index, signed.who, first, part({ answers, authorities: [recSoa("example.net."), recSig("example.net.", T.SOA, "example.net.")], authenticated: true }), { dnssec: { wanted: true, unchecked: false } });
	};
	const target = [recA("x.corp.example.org.", "10.0.10.80"), recSig("x.corp.example.org.", T.A, "corp.example.org.")];
	it("an ordinary CNAME keeps its RRSIG; the target's records and RRSIGs, and the authority, go", () => {
		const done = cutAt([recCname("a.example.net.", "x.corp.example.org."), recSig("a.example.net.", T.CNAME, "example.net."), ...target]);
		expect(lines(done.answers)).toEqual(["a.example.net. 300 CNAME x.corp.example.org.", "a.example.net. 300 RRSIG CNAME example.net."]);
		expect([done.authorities, done.ad, done.pending.question.name]).toEqual([[], true, "x.corp.example.org."]);
	});
	it("a CNAME made from a wildcard: the same, and AD is 0", () => {
		const done = cutAt([recCname("a.example.net.", "x.corp.example.org."), recSig("a.example.net.", T.CNAME, "example.net.", { labels: 2 }), ...target]);
		expect([lines(done.answers).length, done.ad]).toEqual([2, false]);
	});
	it("a CNAME with no RRSIG, as one made from a DNAME is: the CNAME alone, AD 0", () => {
		const done = cutAt([recCname("a.example.net.", "x.corp.example.org."), ...target]);
		expect([lines(done.answers), done.ad]).toEqual([["a.example.net. 300 CNAME x.corp.example.org."], false]);
	});
});

describe("3.45 and 3.46 DS, A and ANY at a name above a zone of ours", () => {
	const lanZone = (hidden = false) => hosted("lan.home.example.com.", {}, { hidden });
	const parentHosted = (extra = {}) => indexOf([hosted("example.com.", extra), lanZone()]);
	for (const [what, type, over] of [["A", T.A, {}], ["DS", T.DS, {}], ["ANY over TCP", T.ANY, { transport: "tcp" }]]) {
		it(`3.45 ${what} at home.example.com.: NOERROR, no answer, the SOA of whoever answered, AD 0, nodata`, () => {
			const r = ask(parentHosted(), "home.example.com.", type, { over });
			expect(withKind(r)).toMatchObject({ rcode: 0, ad: false, answers: [], authorities: [SOA("example.com.")], limit: "nodata" });
		});
	}
	it("3.45 the resolver's NXDOMAIN, NSEC records and RRSIGs become NODATA with the SOA alone", () => {
		const index = indexOf([routed("example.com.", "forward"), lanZone()]);
		const first = ask(index, "home.example.com.", T.A, asking);
		const nx = part({ rcode: 3, authenticated: true, authorities: [recSoa("example.com."), recSig("example.com.", T.SOA, "example.com."), recNsec("a.example.com.", "z.example.com."), recSig("a.example.com.", T.NSEC, "example.com.")] });
		const done = again(index, asking.who, first, nx);
		expect(withKind(done)).toMatchObject({ rcode: 0, ad: false, answers: [], authorities: ["example.com. 300 SOA ns1.example.com. serial 1 minimum 300"], limit: "nodata" });
	});
	it("3.46 the zone hidden, for a client outside: NXDOMAIN", () => expect(ask(indexOf([hosted("example.com.", {}), lanZone(true)]), "home.example.com.", T.A, { who: outside() }).rcode).toBe(3));
	it("3.46 other.home.example.com.: NXDOMAIN", () => expect(ask(parentHosted(), "other.home.example.com.", T.A).rcode).toBe(3));
	it("3.46 a CNAME to home.example.com.: the CNAME and NODATA", () => {
		const r = ask(parentHosted({ "a.example.com.": alias("home.example.com.") }), "a.example.com.", T.A);
		expect(brief(r)).toMatchObject({ rcode: 0, answers: ["a.example.com. 3600 CNAME home.example.com."], authorities: [SOA("example.com.")] });
	});
	it("3.46 a forward zone's own apex that its forwarder denies: NODATA", () => {
		const index = indexOf([routed("home.example.com.", "forward"), hosted("lan.home.example.com.", {})]);
		const first = ask(index, "home.example.com.", T.A, asking);
		const done = again(index, asking.who, first, part({ rcode: 3, authorities: [recSoa("example.com.")] }));
		expect([done.rcode, done.limit.kind]).toEqual([0, "nodata"]);
	});
	it("3.46 home covered by a wildcard with A: the wildcard's A", () => {
		const r = ask(parentHosted({ "*.example.com.": host("10.0.10.30") }), "home.example.com.", T.A);
		expect(lines(r.answers)).toEqual(["home.example.com. 3600 A 10.0.10.30"]);
	});
});

describe("settle, 6.8: a stale denial that becomes NODATA", () => {
	it("carries extended error 3, not 19, and keeps only the SOA", () => {
		const index = indexOf([hosted("example.com.", {}), hosted("lan.home.example.com.", {})]);
		const denied = { ...ask(index, "other.example.com.", T.A), steps: [{ name: "home.example.com.", found: "resolver", zone: null }], error: { code: 19, text: "Stale NXDOMAIN Answer" }, ad: true };
		expect(denied.rcode).toBe(3);
		const done = settle(index, client(), denied);
		expect([done.rcode, done.ad, done.error, done.limit.kind, done.authorities.map((x) => x.type)]).toEqual([0, false, { code: 3, text: "Stale Answer" }, "nodata", [T.SOA]]);
	});
	it("leaves a denial of a name beside a zone alone", () => {
		const index = indexOf([hosted("example.com.", {}), hosted("lan.home.example.com.", {})]);
		expect(settle(index, client(), ask(index, "other.example.com.", T.A)).rcode).toBe(3);
	});
});

describe("3.47 resume for CNAME and ANY, the target in a hosted zone", () => {
	// ANY is answered with HINFO and never asked, so a pending ANY is made by hand from the CNAME question
	const pendingFor = (index, type) => {
		const first = ask(index, "app.example.net.", T.CNAME, asking);
		return type === T.CNAME ? first : { ...first, pending: { ...first.pending, question: { name: "app.example.net.", type, class: 1 } } };
	};
	for (const present of [true, false]) {
		for (const type of [T.CNAME, T.ANY]) {
			it(`type ${type}, target ${present ? "present" : "absent"}: the CNAME alone, NOERROR`, () => {
				const index = indexOf([hosted("example.com.", present ? { "host.example.com.": host("10.0.10.20") } : {})]);
				const done = again(index, asking.who, pendingFor(index, type), part({ answers: [recCname("app.example.net.", "host.example.com.")] }));
				expect([done.rcode, lines(done.answers), done.pending]).toEqual([0, ["app.example.net. 300 CNAME host.example.com."], null]);
			});
		}
	}
});

describe("3.48 to 3.52 the reserved names, hosted", () => {
	const names = ["home.arpa.", "service.arpa.", "10.in-addr.arpa.", "16.172.in-addr.arpa.", "31.172.in-addr.arpa.", "168.192.in-addr.arpa.", "254.169.in-addr.arpa.", "64.100.in-addr.arpa.", "127.100.in-addr.arpa.", "127.in-addr.arpa.", "d.f.ip6.arpa."];
	const solo = (name, extra = [], lists = {}) => indexOf([hosted(name, {}), ...extra], lists);
	const own = (name) => ({ rcode: 0, aa: true, answers: [], authorities: [SOA(name)], pending: null });
	it.each(names)("3.48 %s with DO, recursion and RD: pending for DS at that name, route null, proof true", (name) => {
		const r = ask(solo(name), name, T.DS, signed);
		expect(r.pending).toEqual({ question: { name, type: T.DS, class: 1 }, route: null, proof: true, reply: null });
	});
	it("3.49 home.arpa. without DO, with RD=0, without recursion, and for NS, SOA and A: the child's own answer", () => {
		const index = solo("home.arpa.");
		const cases = [
			[T.DS, { who: client({ recursion: true }), over: { recurse: true } }],
			[T.DS, { who: client({ recursion: true }), over: { recurse: false, dnssec: { wanted: true, unchecked: false } } }],
			[T.DS, { who: client({ recursion: false }), over: { recurse: true, dnssec: { wanted: true, unchecked: false } } }]
		];
		for (const [type, over] of cases) expect(brief(ask(index, "home.arpa.", type, over))).toMatchObject({ ...own("home.arpa."), ad: false });
		for (const type of [T.NS, T.SOA, T.A]) expect(ask(index, "home.arpa.", type, signed).pending).toBeNull();
	});
	it.each(["lan.example.com.", "x.home.arpa.", "10.0.10.in-addr.arpa.", "15.172.in-addr.arpa.", "32.172.in-addr.arpa.", "63.100.in-addr.arpa.", "128.100.in-addr.arpa."])("3.50 %s isn't listed: the child's NODATA, nobody asked", (name) => {
		expect(brief(ask(solo(name), name, T.DS, signed))).toMatchObject(own(name));
	});
	describe("3.51 home.arpa. hosted, with a parent", () => {
		it("hosted with a cut: the parent's answer", () => expect(brief(ask(solo("home.arpa.", [hosted("arpa.", { "home.arpa.": cut("ns.example.net.") })]), "home.arpa.", T.DS, signed))).toMatchObject({ rcode: 0, authorities: [SOA("arpa.")], pending: null }));
		it("hosted without: NODATA", () => expect(brief(ask(solo("home.arpa.", [hosted("arpa.", {})]), "home.arpa.", T.DS, signed))).toMatchObject(own("home.arpa.")));
		it("forward zone for the root: pending with that route", () => {
			const r = ask(solo("home.arpa.", [routed(".", "forward")]), "home.arpa.", T.DS, signed);
			expect(r.pending).toMatchObject({ route: { kind: "forward", zone: "." }, proof: true });
		});
		it("the same but closed to this view: NODATA", () => expect(brief(ask(solo("home.arpa.", [routed(".", "forward", { views: ["guest"] })]), "home.arpa.", T.DS, signed))).toMatchObject(own("home.arpa.")));
		it("failed: NODATA", () => expect(brief(ask(solo("home.arpa.", [], { failed: [{ zone: "arpa.", hidden: false }] }), "home.arpa.", T.DS, signed))).toMatchObject(own("home.arpa.")));
	});
	describe("3.52 resume with proof", () => {
		const index = solo("home.arpa.");
		const first = () => ask(index, "home.arpa.", T.DS, signed);
		const go = (p) => resume(gen(index), signed.who, first(), p, options({ recurse: true, dnssec: { wanted: true, unchecked: false } }));
		it("NOERROR with NSEC and RRSIGs is passed on, AA=0", () => {
			const done = go(part({ answers: [], authorities: [recSoa("arpa."), recNsec("home.arpa.", "x.arpa."), recSig("home.arpa.", T.NSEC, "arpa.")], authenticated: true }));
			expect([done.rcode, done.aa, done.authorities.map((r) => r.type), done.ad]).toEqual([0, false, [T.SOA, T.NSEC, T.RRSIG], true]);
		});
		it("NXDOMAIN is NODATA with the SOA that came with it, and no NSEC", () => {
			const done = go(part({ rcode: 3, authorities: [recSoa("arpa."), recNsec("home.arpa.", "x.arpa."), recSig("home.arpa.", T.NSEC, "arpa.")] }));
			expect([done.rcode, lines(done.authorities)]).toEqual([0, ["arpa. 300 SOA ns1.arpa. serial 1 minimum 300"]]);
		});
		it("null is the child's NODATA, AA=1, the SOA with a TTL of at most 5", () => {
			const done = go(null);
			expect([done.rcode, done.aa, done.authorities.map((r) => [r.type, r.ttl <= 5]), done.pending, done.error]).toEqual([0, true, [[T.SOA, true]], null, null]);
			expect(lines(done.authorities)[0]).toContain("home.arpa.");
		});
	});
});

describe("3.54 the reserved names as forward and stub zones", () => {
	for (const kind of ["forward", "stub"]) {
		for (const name of ["home.arpa.", "168.192.in-addr.arpa."]) {
			describe(`${name} as a ${kind} zone`, () => {
				const index = (extra = []) => indexOf([routed(name, kind), ...extra]);
				it("DS with DO: pending with route null and no proof", () => expect(ask(index(), name, T.DS, signed).pending).toMatchObject({ route: null, proof: false }));
				it("DS without DO: the zone's own route", () => expect(ask(index(), name, T.DS, asking).pending.route).toMatchObject({ kind, zone: name }));
				it("PTR: the zone's own route", () => expect(ask(index(), `x.${name}`, 12, asking).pending.route).toMatchObject({ kind, zone: name }));
				it("a view that may not use the zone: REFUSED", () => expect(ask(indexOf([routed(name, kind, { views: ["guest"] })]), name, T.DS, signed).rcode).toBe(5));
				it("a hosted parent without a cut: the zone's own route", () => expect(ask(index([hosted(name.slice(name.indexOf(".") + 1), {})]), name, T.DS, signed).pending.route).toMatchObject({ kind, zone: name }));
				it("a forward zone for the root around it: the root's route", () => expect(ask(index([routed(".", "forward")]), name, T.DS, signed).pending.route).toMatchObject({ kind: "forward", zone: "." }));
			});
		}
	}
});

describe("3.57 a signed stub or forward zone: DS asks once more, above", () => {
	const SIGNED_BY_ZONE = [recSoa("sub.example.org."), recNsec("sub.example.org.", "a.sub.example.org.", [T.SOA, T.NS]), recSig("sub.example.org.", T.NSEC, "sub.example.org.")];
	const cases = [
		["an NSEC with SOA in its type list, signed by the zone", SIGNED_BY_ZONE, true],
		["an NSEC3 signed by the zone", [record("h.sub.example.org.", 50, {}), recSig("h.sub.example.org.", 50, "sub.example.org.")], true],
		["no signatures", [recSoa("sub.example.org.")], false],
		["an NSEC (NS, no SOA) signed by the parent", [recNsec("sub.example.org.", "a.sub.example.org.", [T.NS]), recSig("sub.example.org.", T.NSEC, "example.org.")], false]
	];
	for (const kind of ["stub", "forward"]) {
		for (const [what, authorities, asksAgain] of cases) {
			it(`${kind} zone, ${what}: ${asksAgain ? "asked again, above" : "the reply stands"}`, () => {
				const index = indexOf([routed("sub.example.org.", kind)]);
				const first = ask(index, "sub.example.org.", T.DS, signed);
				const done = resume(gen(index), signed.who, first, part({ authorities }), options({ recurse: true, dnssec: { wanted: true, unchecked: false } }));
				if (asksAgain) {
					expect(done.pending).toMatchObject({ question: { name: "sub.example.org.", type: T.DS }, route: null, proof: false });
					expect(done.pending.reply.authorities).toEqual(authorities);
				} else {
					expect(done.pending).toBeNull();
					expect(done.rcode).toBe(0);
				}
			});
		}
	}
	it("with a hosted parent without a cut, the first reply stands", () => {
		const index = indexOf([hosted("example.org.", {}), routed("sub.example.org.", "stub")]);
		const first = ask(index, "sub.example.org.", T.DS, signed);
		expect(resume(gen(index), signed.who, first, part({ authorities: SIGNED_BY_ZONE }), options({ recurse: true, dnssec: { wanted: true, unchecked: false } })).pending).toBeNull();
	});
	it("with a forward zone for the root around it, it asks that route", () => {
		const index = indexOf([routed(".", "forward"), routed("sub.example.org.", "stub")]);
		const first = ask(index, "sub.example.org.", T.DS, signed);
		const done = resume(gen(index), signed.who, first, part({ authorities: SIGNED_BY_ZONE }), options({ recurse: true, dnssec: { wanted: true, unchecked: false } }));
		expect(done.pending.route).toMatchObject({ kind: "forward", zone: "." });
	});
	it("for the root itself there is no side above: the first reply stands", () => {
		const index = indexOf([routed(".", "stub")]);
		const first = ask(index, ".", T.DS, signed);
		expect(resume(gen(index), signed.who, first, part({ authorities: [recSig(".", T.NSEC, ".")] }), options({ recurse: true, dnssec: { wanted: true, unchecked: false } })).pending).toBeNull();
	});
	describe("what comes back from above", () => {
		const second = () => {
			const index = indexOf([routed("sub.example.org.", "stub")]);
			const first = ask(index, "sub.example.org.", T.DS, signed);
			const opts = options({ recurse: true, dnssec: { wanted: true, unchecked: false } });
			const mid = resume(gen(index), signed.who, first, part({ authorities: SIGNED_BY_ZONE }), opts);
			return (p) => resume(gen(index), signed.who, mid, p, opts);
		};
		it("NOERROR is passed on", () => expect(second()(part({ answers: [record("sub.example.org.", T.DS, { keyTag: 1 })], authenticated: true })).answers).toHaveLength(1));
		it("NXDOMAIN: the first reply", () => expect(lines(second()(part({ rcode: 3, authorities: [recSoa("example.org.")] })).authorities)).toEqual(lines(SIGNED_BY_ZONE)));
		it("a failure: the first reply, every TTL at most 5", () => {
			const done = second()(null);
			expect(done.authorities.map((r) => r.ttl <= 5)).toEqual(SIGNED_BY_ZONE.map(() => true));
			expect(done.rcode).toBe(0);
		});
	});
});

describe("3.58 DS through an alias", () => {
	const dnssec = { dnssec: { wanted: true, unchecked: false } };
	const cases = {
		"a cut in a hosted zone, over its delegation route": { index: indexOf([hosted("example.com.", { "sub.example.com.": cut("ns.example.net.") })]), alias: "alias.sub.example.com.", target: "sub.example.com." },
		"a stub zone, over its own route": { index: indexOf([routed("sub.example.org.", "stub")]), alias: "alias.sub.example.org.", target: "sub.example.org." },
		"a reserved forward zone": { index: indexOf([routed("home.arpa.", "forward")]), alias: "alias.home.arpa.", target: "home.arpa." }
	};
	const mark = (r) => (r.pending === null ? null : [r.pending.question.name, r.pending.route?.id ?? null, r.pending.proof]);
	for (const [kind, { index, alias: aliasName, target }] of Object.entries(cases)) {
		it(`${kind}: for DS the CNAME and then what a direct DS gives, with no loop`, () => {
			const direct = ask(index, target, T.DS, signed);
			const first = ask(index, aliasName, T.DS, signed);
			expect(first.pending.question.name).toBe(aliasName);
			const through = resume(gen(index), signed.who, first, part({ answers: [recCname(aliasName, target)] }), options({ recurse: true, ...dnssec }));
			expect(through.rcode).toBe(direct.rcode);
			expect(lines(through.answers)).toEqual([`${aliasName} 300 CNAME ${target}`, ...lines(direct.answers)]);
			expect(lines(through.authorities)).toEqual(lines(direct.authorities));
			expect(mark(through)).toEqual(mark(direct));
		});
	}
	it("a cut in a hosted zone, for A: the part is not cut, the servers' own chain stands", () => {
		const { index, alias: aliasName, target } = cases["a cut in a hosted zone, over its delegation route"];
		const first = ask(index, aliasName, T.A, asking);
		const done = again(index, asking.who, first, part({ answers: [recCname(aliasName, target), recA(target, "10.0.10.99")] }));
		expect([lines(done.answers).length, done.pending]).toEqual([2, null]);
	});
	it("a hosted zone: the CNAME, then the zone's own NODATA, as a direct DS gives", () => {
		const index = indexOf([hosted("example.com.", { "alias.example.com.": alias("sub.example.org.") }), hosted("sub.example.org.", {})]);
		const through = ask(index, "alias.example.com.", T.DS, signed);
		const direct = ask(index, "sub.example.org.", T.DS, signed);
		expect(lines(through.answers)).toEqual(["alias.example.com. 3600 CNAME sub.example.org."]);
		expect([through.rcode, lines(through.authorities)]).toEqual([direct.rcode, lines(direct.authorities)]);
	});
});
