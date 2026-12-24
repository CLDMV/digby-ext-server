/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/fix3b.test.vitest.mjs
 *	@Date: 2026-12-23T15:50:00-08:00 (1798069800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T15:50:00-08:00 (1798069800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The closing round of the S5 follow-up in `miss.mjs` (CLDMV/digby#13, brief engine-s5-fix3b). F1: a CNAME or ANY question
 * below a DNAME takes the DNAME, its RRSIG over type DNAME and the made-up CNAME. F2: in an ordinary part a DNAME and an RRSIG belong to
 * the chain. F4: the hosted zone through `miss` and `resume`. F5: one fault per query, and the first look in `fetch` is safe too. No
 * sleeps: the clock stand-in and calls the rows end themselves.
 */

import { describe, expect, it } from "vitest";
import { answer, resume } from "../../src/lib/engine/answer.mjs";
import { CLASS, NAME, TYPE, a, ask, fill, good, make, settled } from "../helpers/miss-env.mjs";
import { client as lanClient, host, hosted, indexOf, options as zoneOptions } from "../helpers/s3-zones.mjs";

const outside = { lan: false, from: "203.0.113.9" };
const HOSTED = "www.lan.example.com.";
const cname = (name, target, ttl = 3600) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } });
const dname = (name, target = "example.org.", ttl = 3600) => ({ name, type: 39, class: CLASS.IN, ttl, data: { target } });
const sig = (name, typeCovered, ttl = 3600) => ({ name, type: 46, class: CLASS.IN, ttl, data: { typeCovered } });
const part = (answers, over = {}) => ({ rcode: 0, answers, authorities: [], authenticated: false, next: null, ...over });
const ESCAPED = "a\\.example.net.";
const thrower = () => {
	throw new RangeError("the cache is broken");
};
async function unhandledDuring(body) {
	const seen = [];
	const note = (reason) => seen.push(reason);
	process.on("unhandledRejection", note);
	try {
		await body();
		await new Promise((done) => setImmediate(done));
	} finally {
		process.off("unhandledRejection", note);
	}
	return seen;
}
const dnssec = { wanted: true, unchecked: false };

describe("S5 fix3b F1: a CNAME or ANY question below a DNAME", () => {
	for (const [kind, type] of [["CNAME", TYPE.CNAME], ["ANY", TYPE.ANY]]) {
		const accepted = [
			["the ancestor's DNAME and the CNAME the server made", NAME, part([dname("example.net."), cname(NAME, "www.example.org.")])],
			["the same, the CNAME listed first", NAME, part([cname(NAME, "www.example.org."), dname("example.net.")])],
			["the same with the DNAME's RRSIG over type DNAME", NAME, part([dname("example.net."), sig("example.net.", 39), cname(NAME, "www.example.org.")])],
			["a DNAME of the root", NAME, part([dname("."), cname(NAME, "www.example.org.")])],
			["a DNAME of the parent's parent, and the CNAME's own RRSIG", NAME, part([dname("net."), cname(NAME, "www.example.org."), sig(NAME, 5)])],
			["no DNAME: the records at the name itself", NAME, part([cname(NAME, "www.example.org."), sig(NAME, 5)])]
		];
		for (const [label, name, answer] of accepted) {
			it(`fix3b.1.1 ${kind} accepted: ${label}`, async () => {
				const env = make();
				const result = await fill(env, answer, { ...outside, type, name, dnssec });
				expect(result.status).toBe("ok");
				expect(env.stats.fault).toBe(0);
			});
		}
		const refused = [
			["a DNAME without the CNAME", NAME, part([dname("example.net.")])],
			["a DNAME and its RRSIG without the CNAME", NAME, part([dname("example.net."), sig("example.net.", 39)])],
			["the DNAME of another tree", NAME, part([dname("example.org."), cname(NAME, "www.example.org.")])],
			["the DNAME of a name below the question's", NAME, part([dname("x.www.example.net."), cname(NAME, "www.example.org.")])],
			["the first part and the address of a hosted name", NAME, part([dname("example.net."), cname(NAME, HOSTED), a(HOSTED, "203.0.113.7")])],
			["the first part and the address of the ancestor", NAME, part([dname("example.net."), cname(NAME, "www.example.org."), a("example.net.", "203.0.113.7")])],
			["the first part and the ancestor's RRSIG over type A", NAME, part([dname("example.net."), cname(NAME, "www.example.org."), sig("example.net.", 1)])],
			["the first part and an RRSIG with no covered type", NAME, part([dname("example.net."), cname(NAME, "www.example.org."), { name: "example.net.", type: 46, class: CLASS.IN, ttl: 60, data: {} }])],
			["an RRSIG over type DNAME at a name that has no DNAME", NAME, part([dname("example.net."), cname(NAME, "www.example.org."), sig("net.", 39)])],
			["the question a\\.example.net. with the DNAME of example.net. (not an ancestor, by labels)", ESCAPED, part([dname("example.net."), cname(ESCAPED, "www.example.org.")])]
		];
		for (const [label, name, answer] of refused) {
			it(`fix3b.1.2 ${kind} refused: ${label}`, async () => {
				const env = make();
				const result = await fill(env, answer, { ...outside, type, name, dnssec });
				expect(result.status).toBe("failed");
				expect(env.stats.fault).toBe(1);
			});
		}
	}
});

describe("S5 fix3b F2: in an ordinary part a DNAME and an RRSIG belong to the chain", () => {
	const A1 = "www.example.org.";
	const B1 = "www.example.com.";
	const accepted = [
		["two DNAMEs with their made-up CNAMEs and RRSIGs over all of it, the address at the end", NAME, TYPE.A,
			part([sig("example.net.", 39), dname("example.net."), cname(NAME, A1), sig(NAME, 5), dname("example.org.", "example.com."), cname(A1, B1), sig(A1, 5), a(B1, "10.0.10.7"), sig(B1, 1)])],
		["a DNAME above the end of the chain, and an RRSIG over it", NAME, TYPE.A, part([cname(NAME, A1), dname("example.org.", "example.com."), sig("example.org.", 39), a(A1, "10.0.10.7")])],
		["the same with next at the end of the chain", NAME, TYPE.A, part([dname("example.net."), cname(NAME, A1), sig("example.net.", 39), sig(NAME, 5)], { next: A1 })],
		["a DNAME question at its owner", "example.net.", 39, part([dname("example.net."), sig("example.net.", 39)])],
		["a DNAME question below a DNAME above it", "a.example.net.", 39, part([dname("net."), dname("a.example.net."), sig("a.example.net.", 39)])],
		["the DNAME of the root", NAME, TYPE.A, part([dname("."), cname(NAME, A1), a(A1, "10.0.10.7")])]
	];
	for (const [label, name, type, answer] of accepted) {
		it(`fix3b.2.1 accepted: ${label}`, async () => {
			const env = make();
			const result = await fill(env, answer, { ...outside, type, name, dnssec });
			expect(result.status).toBe("ok");
			expect(env.stats.fault).toBe(0);
		});
	}
	const refused = [
		["a DNAME of another tree beside the address", part([dname("example.com."), a(NAME, "10.0.10.7")])],
		["the DNAME of the question's own name, for an address question", part([dname(NAME), a(NAME, "10.0.10.7")])],
		["the DNAME of a name below the question's", part([dname("x.www.example.net."), a(NAME, "10.0.10.7")])],
		["an RRSIG at a name outside the chain", part([a(NAME, "10.0.10.7"), sig("host.example.net.", 1)])],
		["an RRSIG at an ancestor that has no DNAME in the part", part([a(NAME, "10.0.10.7"), sig("example.net.", 1)])],
		["a DNAME of another tree in a part that goes on", part([cname(NAME, "a.example.net."), dname("example.com.")], { next: "a.example.net." })],
		["an RRSIG at a name outside the chain in a part that goes on", part([cname(NAME, "a.example.net."), sig("host.example.net.", 5)], { next: "a.example.net." })]
	];
	for (const [label, answer] of refused) {
		it(`fix3b.2.2 refused: ${label}`, async () => {
			const env = make();
			const result = await fill(env, answer, { ...outside, dnssec });
			expect(result.status).toBe("failed");
			expect(env.stats.fault).toBe(1);
		});
	}
	it("fix3b.2.3 a DNAME question: a DNAME of another name than its own end is refused", async () => {
		const env = make();
		const result = await fill(env, part([dname("example.org.")]), { ...outside, type: 39, name: "example.net." });
		expect(result.status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});

	it("fix3b.2.4 a long chain beside many DNAMEs: the chain's names are taken apart once, not once for each DNAME", async () => {
		// only the last name of the chain is below the DNAMEs' owners, so a check that walks the chain walks all of it
		const links = 200;
		const at = (i) => (i === 0 ? NAME : i === links ? "end.example.org." : `n${i}.example.com.`);
		const chain = Array.from({ length: links }, (_, i) => cname(at(i), at(i + 1)));
		const answer = part([...chain, ...Array.from({ length: 500 }, () => dname("example.org.")), a(at(links), "10.0.10.7")]);
		const env = make();
		const { slice } = String.prototype;
		let cuts = 0;
		String.prototype.slice = function (...args) {
			cuts++;
			return Reflect.apply(slice, this, args);
		};
		let result;
		try {
			result = await fill(env, answer, { ...outside, dnssec });
		} finally {
			String.prototype.slice = slice;
		}
		expect(result.status).toBe("ok");
		expect(env.stats.fault).toBe(0);
		expect(cuts).toBeLessThan(20000); // about 200,000 when every DNAME is compared with every name of the chain
	});
});

describe("S5 fix3b F4: the hosted zone through miss and resume", () => {
	const index = indexOf([hosted("lan.example.com.", { [HOSTED]: host("10.0.10.20") }, { hidden: true })]);
	const generation = { zones: index };
	const who = lanClient({ recursion: true });
	const begin = () => answer(generation, who, { name: NAME, type: TYPE.A, class: 1 }, zoneOptions({ recurse: true }));
	const outsideAddresses = (rows) => rows.filter((row) => row.data?.address === "203.0.113.7");

	it("fix3b.4.1 the CNAME into the hosted zone: miss takes it and resume answers with the zone's own address, not the one from outside", async () => {
		const env = make();
		const first = begin();
		expect(first.pending.question.name).toBe(NAME);
		const result = await fill(env, part([cname(NAME, HOSTED), a(HOSTED, "203.0.113.7")]), { name: NAME });
		expect(result.status).toBe("ok");
		const done = resume(generation, who, first, result.entry.answer, zoneOptions({ recurse: true }));
		expect(done.answers.map((row) => row.data.address ?? null).filter((address) => address !== null)).toEqual(["10.0.10.20"]);
		expect(outsideAddresses(done.answers)).toEqual([]);
	});
	it("fix3b.4.2 a DNAME without its CNAME and the hosted name's address: miss refuses, no entry holds the address, and resume with no part is SERVFAIL", async () => {
		const env = make();
		const first = begin();
		const result = await fill(env, part([dname("example.net.", "lan.example.com."), a(HOSTED, "203.0.113.7")]), { name: NAME });
		expect(result.status).toBe("failed");
		expect(result.entry).toBeUndefined();
		expect(env.stats.fault).toBe(1);
		expect(await ask(env, { name: NAME })).toMatchObject({ status: "failed", reason: "stored" });
		expect(env.cache.size().entries).toBe(1);
		// the failed call is what resume gets as no part: SERVFAIL, and nothing from outside in it
		const done = resume(generation, who, first, null, zoneOptions({ recurse: true }));
		expect(done.rcode).toBe(2);
		expect(outsideAddresses(done.answers)).toEqual([]);
	});
	it("fix3b.4.3 the hosted name's address alone: miss refuses, no entry holds the address, and resume with no part is SERVFAIL", async () => {
		const env = make();
		const first = begin();
		const result = await fill(env, part([a(HOSTED, "203.0.113.7")]), { name: NAME });
		expect(result.status).toBe("failed");
		expect(result.entry).toBeUndefined();
		expect(env.stats.fault).toBe(1);
		expect(await ask(env, { name: NAME })).toMatchObject({ status: "failed", reason: "stored" });
		expect(env.cache.size().entries).toBe(1);
		// the failed call is what resume gets as no part: SERVFAIL, and nothing from outside in it
		const done = resume(generation, who, first, null, zoneOptions({ recurse: true }));
		expect(done.rcode).toBe(2);
		expect(outsideAddresses(done.answers)).toEqual([]);
	});
});

describe("S5 fix3b F5: one fault for a query, and a safe first look", () => {
	it("fix3b.5.1 the look throws at stale.wait and again at the deadline: three waiting queries raise three faults, not six", async () => {
		const env = make();
		await fill(env, good("10.0.10.60"), outside);
		env.clock.advance(61_000);
		const got = [];
		const seen = await unhandledDuring(async () => {
			for (const from of ["203.0.113.10", "203.0.113.11", "203.0.113.12"]) {
				ask(env, { ...outside, from, deadline: env.clock.now() + 3000 }).then((result) => got.push(result));
			}
			env.cache.lookup = thrower;
			env.clock.advance(env.policy.stale.wait);
			await settled();
			expect(got).toEqual([]);
			expect(env.stats.fault).toBe(3);
			env.clock.advance(3000 - env.policy.stale.wait);
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed", "failed", "failed"]);
		expect(got.map((result) => result.error?.code)).toEqual([22, 22, 22]);
		expect(env.stats.fault).toBe(3);
		expect(seen).toEqual([]);
		env.miss.close();
	});
	it("fix3b.5.2 the first look in fetch throws: fetch doesn't reject, one fault, the call starts and its answer settles the query", async () => {
		const env = make();
		const real = env.cache.lookup;
		let first = true;
		env.cache.lookup = (...args) => {
			if (!first) return real(...args);
			first = false;
			return thrower();
		};
		let pending;
		const seen = await unhandledDuring(async () => {
			pending = ask(env, outside);
			expect(env.calls).toHaveLength(1);
			env.calls[0].done(good("10.0.10.7"));
			expect((await pending).status).toBe("ok");
		});
		expect(seen).toEqual([]);
		expect(env.stats.fault).toBe(1);
		env.miss.close();
	});
	it("fix3b.5.3 the first look throws and so do the timers' looks: still one fault for the query", async () => {
		const env = make();
		env.cache.lookup = thrower;
		const got = [];
		const seen = await unhandledDuring(async () => {
			ask(env, { ...outside, deadline: env.clock.now() + 3000 }).then((result) => got.push(result));
			expect(env.stats.fault).toBe(1);
			env.clock.advance(3000);
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(1);
		expect(seen).toEqual([]);
		env.miss.close();
	});
	it("fix3b.5.4 a lookup (isolated) whose first look throws raises no counter", async () => {
		const env = make();
		env.cache.lookup = thrower;
		const got = [];
		await unhandledDuring(async () => {
			ask(env, { ...outside, isolated: true, deadline: env.clock.now() + 3000 }).then((result) => got.push(result));
			expect(env.stats.fault).toBe(0);
			env.clock.advance(3000);
			await settled();
		});
		expect(got.map((result) => result.status)).toEqual(["failed"]);
		expect(env.stats.fault).toBe(0);
		env.miss.close();
	});
});
