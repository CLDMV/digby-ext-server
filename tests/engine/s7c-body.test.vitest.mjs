/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7c-body.test.vitest.mjs
 *	@Date: 2026-12-25T18:00:00-08:00 (1798250400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T18:00:00-08:00 (1798250400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A fresh answer of the resolver is sent from its stored octets (CLDMV/digby#13, slice S7c), and only where the long
 * way would send the same octets. Each comparison states how many stored bodies the engine that may send one did send, and the
 * other one (which never may). The rows at the end ask `whole` and `briefs` themselves.
 */

import { describe, expect, it, vi } from "vitest";

import { answer, whole } from "../../src/lib/engine/answer.mjs";
import { briefs, stops } from "../../src/lib/engine/zone.mjs";
import { client, heldIndex, indexOf, options, outside, part, recA, recCname, record, recSig, recSoa, routed, host, alias, T } from "../helpers/s3-zones.mjs";
import { edns, follow, hosted, LANC, lan, OUT, OUT_SAME, out } from "../helpers/s7b-env.mjs";
import { pair } from "../helpers/s7c-env.mjs";

const seen = vi.hoisted(() => ({ bodies: 0 }));

vi.mock("../../src/lib/engine/cache.mjs", async (original) => (await import("../helpers/s7c-env.mjs")).counting(await original(), seen));

const WWW = "www.example.net.";
const address = (ttl = 300, to = "203.0.113.7") => (question) => part({ answers: [recA(question.name, to, ttl)] });
/** A chain of `links` CNAMEs from the question's name, with an address at its end. */
const chainOf = (name, links) => {
	const names = [name, ...Array.from({ length: links }, (_, i) => `l${i}.${name}`)];
	return [...names.slice(0, -1).map((from, i) => recCname(from, names[i + 1])), recA(names.at(-1), "203.0.113.7")];
};
const denied = () => part({ rcode: 3, authorities: [recSoa("example.net.")], authenticated: true });

/** Ask the same `times` times: one line for each, `rcode values | bodies of both`, and every pair of replies must be the same. */
async function times(p, count, over, source = lan()) {
	const lines = [];
	for (let i = 0; i < count; i++) {
		const got = await p.ask(over, source);
		expect(got.same).toBe(true);
		lines.push(`${got.reply.rcode} ${got.reply.answers.map((line) => line.split(" ").at(-1)).join(" ")} | ${got.bodies}`);
	}
	return lines;
}

describe("the stored octets are sent", () => {
	it("with the TTLs lowered by the age: 300, then 290 after 10 s; one call, one body", async () => {
		const p = await pair({ seen, answers: address() });
		const first = await p.ask({ name: WWW });
		p.advance(10_000);
		const second = await p.ask({ name: WWW });
		expect([first.same, second.same]).toEqual([true, true]);
		expect([first.reply.answers, second.reply.answers]).toEqual([[`${WWW} 300 A 203.0.113.7`], [`${WWW} 290 A 203.0.113.7`]]);
		expect([first.bodies, second.bodies]).toEqual([
			[0, 0],
			[1, 0]
		]);
		expect(p.fast.calls.length).toBe(1);
		expect([p.fast.counters().source.resolver, p.fast.counters().source.cache]).toEqual([1, 1]);
	});

	it("with the age rounded up: TTL 100 at 10.001 s gives 89, a \"no\" of 300 s at 299.5 s gives 0", async () => {
		const p = await pair({ seen, answers: (question) => (question.name === "no.example.net." ? denied() : address(100)(question)) });
		await p.ask({ name: WWW });
		await p.ask({ name: "no.example.net." });
		p.advance(10_001);
		const a = await p.ask({ name: WWW });
		p.advance(289_499);
		const no = await p.ask({ name: "no.example.net." });
		expect([a.same, a.bodies, a.reply.answers]).toEqual([true, [1, 0], [`${WWW} 89 A 203.0.113.7`]]);
		expect([no.same, no.bodies, no.reply.rcode, no.reply.authorities]).toEqual([true, [1, 0], 3, ["example.net. 0 SOA"]]);
	});

	it("for chains of 15 and 16 links; 17 and 18 are SERVFAIL on every hit", async () => {
		const p = await pair({ seen, answers: (question) => part({ answers: chainOf(question.name, Number(question.name.slice(1, 3))) }) });
		for (const links of [15, 16, 17, 18]) {
			const name = `c${links}.example.net.`;
			const got = [];
			for (let i = 0; i < 3; i++) {
				const one = await p.ask({ name });
				expect(one.same).toBe(true);
				got.push([one.reply.rcode, one.reply.answers.length, ...one.bodies]);
			}
			const whole17 = links <= 16;
			expect([links, got]).toEqual([links, [0, 1, 1].map((body) => (whole17 ? [0, links + 1, body, 0] : [2, 0, 0, 0]))]);
		}
		expect(p.fast.calls.length).toBe(4);
	});

	it("the rate limiter counts it under the same kind and name, and a slipped reply has the same octets", async () => {
		const answers = (question) => part({ rcode: question.name.startsWith("gone") ? 3 : 0, authorities: [recSoa("example.net.")] });
		const p = await pair({ seen, policy: { rrl: { rate: 1, window: 5, slip: 1 } }, answers });
		const names = ["no1.example.net.", "no2.example.net.", "gone.example.net."];
		for (const name of names) await p.ask({ name });
		p.advance(10_000);
		const got = [];
		for (const name of names) {
			const one = await p.ask({ name });
			got.push([one.same, ...one.bodies, p.fast.counters().truncated.limited]);
		}
		// the second "no such type" of the zone is over the limit, the "no such name" counts apart
		expect(got).toEqual([
			[true, 1, 0, 1],
			[true, 1, 0, 2],
			[true, 1, 0, 2]
		]);
	});

	// the misses refuse such an answer, so none is kept and `whole` isn't asked: "whole itself" below asks it
	it("never for a chain that comes back to a name: SERVFAIL every time", async () => {
		const answers = (question) => {
			const [q, a, b] = [question.name, `a.${question.name}`, `b.${question.name}`];
			const back = q.startsWith("back") ? [recCname(q, a), recCname(a, q)] : [recCname(q, a), recCname(a, b), recCname(b, a)];
			return part({ answers: [...back, recA(q.startsWith("back") ? q : a, "203.0.113.7")] });
		};
		const p = await pair({ seen, answers });
		expect(await times(p, 3, { name: "back.example.net." })).toEqual(Array(3).fill("2  | 0,0"));
		expect(await times(p, 3, { name: "later.example.net." })).toEqual(Array(3).fill("2  | 0,0"));
	});
});

describe("what of ours makes it the long way", () => {
	const chain = () => part({ answers: [recCname(WWW, "a.example.net."), recCname("a.example.net.", "host.example.com."), recA("host.example.com.", "203.0.113.7")] });
	const ours = (nodes = { "host.example.com.": host("10.0.10.5") }) => hosted("example.com.", nodes);

	it("a zone added over the second target after the answer was kept: our address, the old one in no reply", async () => {
		const p = await pair({ seen, answers: chain });
		expect(await times(p, 2, { name: WWW })).toEqual(["0 a.example.net. host.example.com. 203.0.113.7 | 0,0", "0 a.example.net. host.example.com. 203.0.113.7 | 1,0"]);
		p.push([ours()]);
		expect(await times(p, 2, { name: WWW })).toEqual(Array(2).fill("0 a.example.net. host.example.com. 10.0.10.5 | 0,0"));
		expect(p.fast.calls.length).toBe(1);
	});

	it("the address of a server in our zone is compared: another zone changes nothing, a new address asks again", async () => {
		const zones = (last) => [hosted("example.com.", { "ns1.example.com.": host(`10.0.10.${last}`) })];
		const p = await pair({ seen, zones: zones(1), answers: address(), begin: (question, o) => o.address("ns1.example.com.", null) });
		expect(await times(p, 2, { name: WWW })).toEqual(["0 203.0.113.7 | 0,0", "0 203.0.113.7 | 1,0"]);
		p.push([...zones(1), hosted("zz.example.com.")]);
		expect(await times(p, 1, { name: WWW })).toEqual(["0 203.0.113.7 | 1,0"]);
		expect(p.fast.calls.length).toBe(1);
		p.push(zones(2));
		expect(await times(p, 1, { name: WWW })).toEqual(["0 203.0.113.7 | 0,0"]);
		expect(p.fast.calls.length).toBe(2);
	});

	it("an answer that stops at a zone of ours goes on with our records, every time", async () => {
		const p = await pair({ seen, zones: [ours()], answers: (question, o) => follow(o, question.name, "host.example.com.") });
		expect(await times(p, 3, { name: WWW })).toEqual(Array(3).fill("0 host.example.com. 10.0.10.5 | 0,0"));
	});

	it("NXDOMAIN for a name above a zone of ours is NODATA with only the SOA and AD 0", async () => {
		const p = await pair({ seen, zones: [hosted("deep.gone.example.net.")], answers: denied });
		const over = { name: "gone.example.net.", ad: true, edns: edns({ dnssecOk: true }) };
		for (let i = 0; i < 2; i++) {
			const got = await p.ask(over);
			expect([got.same, got.bodies, got.reply.rcode, got.reply.ad, got.reply.authorities]).toEqual([true, [0, 0], 0, false, ["example.net. 300 SOA"]]);
		}
	});

	it("above a private zone: NODATA on the LAN, NXDOMAIN from the stored octets outside", async () => {
		const p = await pair({ seen, zones: [hosted("deep.quiet.example.net.", {}, { hidden: true })], answers: denied });
		expect(await times(p, 2, { name: "quiet.example.net." })).toEqual(Array(2).fill("0  | 0,0"));
		expect(await times(p, 2, { name: "quiet.example.net." }, out())).toEqual(["3  | 0,0", "3  | 1,0"]);
	});

	for (const kind of ["forward", "stub"]) {
		it(`DS at the top of a signed ${kind} zone is asked above on a kept answer too`, async () => {
			const zone = "signed.example.com.";
			const ds = record(zone, T.DS, { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array(32) });
			const answers = (question, o) =>
				o.route?.zone === zone ? part({ authorities: [recSoa(zone), recSig(zone, T.SOA, zone)] }) : part({ answers: [ds] });
			const p = await pair({ seen, zones: [routed(zone, kind)], answers });
			expect(await times(p, 3, { name: zone, type: T.DS, edns: edns({ dnssecOk: true }) })).toEqual(Array(3).fill("0 1 | 0,0"));
			expect(p.fast.calls.length).toBe(2);
		});
	}

	it("a zone switched off, or on as a private one, after the bodies exist: 60 s at most for who may see it", async () => {
		const p = await pair({ seen, answers: address() });
		const zone = "example.net.";
		/** For a client on the LAN and one outside: the first record, and the stored bodies sent. */
		const both = async () => {
			const lines = [];
			for (const source of [lan(), out()]) {
				const got = await p.ask({ name: WWW }, source);
				expect(got.same).toBe(true);
				lines.push(`${got.reply.answers[0]} | ${got.bodies}`);
			}
			return lines;
		};
		const kept = `${WWW} 300 A 203.0.113.7 | 1,0`;
		const limited = `${WWW} 60 A 203.0.113.7 | 0,0`;
		await both();
		expect(await both()).toEqual([kept, kept]);
		p.push([], undefined, [{ zone, hidden: true }]);
		expect(await both()).toEqual([limited, kept]);
		p.push([], undefined, [{ zone, hidden: false }]);
		expect(await both()).toEqual([limited, limited]);
		p.push([hosted(zone, { [WWW]: host("10.0.10.5") }, { hidden: true })]);
		expect((await both()).map((line) => line.replace(/ [0-9]+ A/, ""))).toEqual([`${WWW} 10.0.10.5 | 0,0`, `${WWW} 203.0.113.7 | 1,0`]);
		p.push([]);
		expect(await both()).toEqual([kept, kept]);
		expect(p.fast.calls.length).toBe(2);
	});

	it("an alias of ours to an outside name keeps the alias in front", async () => {
		const p = await pair({ seen, zones: [ours({ "al.example.com.": alias(WWW) })], answers: address() });
		await p.ask({ name: WWW });
		expect(await times(p, 3, { name: "al.example.com." })).toEqual(Array(3).fill(`0 ${WWW} 203.0.113.7 | 0,0`));
	});

	// a failure to the misses, so none is kept: the rcode test of `whole` is met in "whole itself" below
	it("an answer with rcode REFUSED is never sent from stored octets", async () => {
		const p = await pair({ seen, answers: (question) => part({ rcode: 5, answers: [recA(question.name, "203.0.113.7")] }) });
		const got = await times(p, 3, { name: WWW });
		expect(got.map((line) => line.split("|")[1])).toEqual(Array(3).fill(" 0,0"));
		expect(p.fast.counters().rcode).toEqual(p.slow.counters().rcode);
		expect(p.fast.counters().source).toEqual(p.slow.counters().source);
	});

	it("an answer too large to send is SERVFAIL every time, encoded once for the entry", async () => {
		const answers = (question) => part({ answers: Array.from({ length: 300 }, (_, i) => record(question.name, 16, { strings: [Buffer.from(`${i}`.padStart(250, "x"))] })) });
		const p = await pair({ seen, answers });
		expect(await times(p, 5, { name: WWW, type: 16 })).toEqual(["2  | 0,0", ...Array(4).fill("2  | 1,0")]);
		// the first reply, made while the query waited, and the entry's one body; the long way encodes for each reply
		expect([p.fast.counters().oversize, p.slow.counters().oversize]).toEqual([2, 5]);
		expect([p.fast.counters().fault, p.slow.counters().fault]).toEqual([0, 0]);
		expect(p.fast.counters().source).toEqual(p.slow.counters().source);
	});
});

describe("who is asking", () => {
	const NOREC = Object.freeze({ view: "lan", recursion: false, internal: false, isLan: true });

	it("a client without recursion in the same view is REFUSED after the body exists", async () => {
		const views = Object.freeze({ version: 1, classify: (from) => (from === "10.0.10.99" ? NOREC : LANC) });
		const p = await pair({ seen, views, answers: address() });
		await times(p, 2, { name: WWW });
		expect(await times(p, 2, { name: WWW }, lan(99))).toEqual(Array(2).fill("5  | 0,0"));
	});

	it("a zone held after the body exists is SERVFAIL; released, it is answered again", async () => {
		const zones = [routed("example.net.")];
		const p = await pair({ seen, zones, answers: address() });
		expect(await times(p, 2, { name: WWW })).toEqual(["0 203.0.113.7 | 0,0", "0 203.0.113.7 | 1,0"]);
		p.push(zones, (index) => heldIndex(index, [{ zone: "example.net.", everyone: true }], 1));
		expect(await times(p, 1, { name: WWW })).toEqual(["2  | 0,0"]);
		p.push(zones, (index) => heldIndex(index, [], 2));
		expect(await times(p, 1, { name: WWW })).toEqual(["0 203.0.113.7 | 1,0"]);
		expect(p.fast.calls.length).toBe(1);
	});

	it("view, side of the LAN, DO, CD and route each get their own answer, each from its own body", async () => {
		const views = Object.freeze({ version: 1, classify: (from) => (from.startsWith("10.0.11.") ? OUT_SAME : from.startsWith("10.0.12.") ? OUT : LANC) });
		const p = await pair({ seen, views, answers: (question, o, n) => part({ answers: [recA(question.name, `10.0.20.${n}`)] }) });
		const who = [
			[{}, lan()],
			[{}, out()],
			[{}, { address: "10.0.12.50", port: 40000 }],
			[{ edns: edns({ dnssecOk: true }) }, lan()],
			[{ cd: true }, lan()]
		];
		for (const [over, source] of who) await times(p, 1, { name: WWW, ...over }, source);
		for (const [i, [over, source]] of who.entries()) expect(await times(p, 1, { name: WWW, ...over }, source)).toEqual([`0 10.0.20.${i + 1} | 1,0`]);
		p.push([routed(WWW)]);
		expect(await times(p, 2, { name: WWW })).toEqual(["0 10.0.20.6 | 0,0", "0 10.0.20.6 | 1,0"]);
	});
});

describe("whole itself", () => {
	/** What `whole` says of a kept answer to `q.example.net. A` from a client on the LAN. */
	function says(said, zones = []) {
		const generation = { zones: indexOf(zones) };
		const asker = client({ recursion: true });
		const first = answer(generation, asker, { name: "q.example.net.", type: 1, class: 1 }, options());
		return whole(generation, asker, first, said, (target) => stops(generation.zones, target, { lan: true, route: first.pending.route, type: 1 }));
	}
	const Q = "q.example.net.";

	it("says yes to a plain answer, and changes nothing", () => {
		const said = part({ answers: [recCname(Q, "a.example.net."), recA("a.example.net.", "203.0.113.7")] });
		expect([says(said), says(said)]).toEqual([true, true]);
	});

	it("says no to an answer that goes on, to another rcode, and to a name seen before", () => {
		expect(says(part({ answers: [recCname(Q, "a.example.net.")], next: "host.example.com." }))).toBe(false);
		expect(says(part({ rcode: 5, answers: [recA(Q, "203.0.113.7")] }))).toBe(false);
		expect(says(part({ answers: [recCname(Q, "a.example.net."), recCname("a.example.net.", Q)] }))).toBe(false);
	});

	it("takes the last name from the chain, not from the last CNAME", () => {
		const said = part({ rcode: 3, answers: [recCname(Q, "gone.example.net."), recCname("other.example.net.", "z.example.net.")] });
		expect([says(said), says(said, [hosted("deep.gone.example.net.")])]).toEqual([true, false]);
	});
});

describe("briefs", () => {
	const off = (...list) => indexOf([], { disabled: list.map(([zone, hidden]) => ({ zone, hidden })) });
	const both = (index) => [briefs(index, client()), briefs(index, outside())];

	it("says whether a switched-off zone is one the client may see", () => {
		expect(both(off())).toEqual([false, false]);
		expect(both(off(["a.example.com.", true]))).toEqual([true, false]);
		expect(both(off(["a.example.com.", false]))).toEqual([true, true]);
		expect(both(off(["a.example.com.", true], ["b.example.com.", false]))).toEqual([true, true]);
	});

	it("reads the marks of a `disabled` object once for clients outside, whoever they are", () => {
		const at = new Map([["a.example.com.", "lan"]]);
		const values = vi.spyOn(at, "values");
		const disabled = { at };
		expect([briefs({ disabled }, outside()), briefs({ disabled }, client()), briefs({ disabled }, outside())]).toEqual([false, true, false]);
		expect(values).toHaveBeenCalledTimes(1);
	});
});
