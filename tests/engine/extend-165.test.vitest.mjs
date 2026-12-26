/**
 * @fileoverview An answer the resolver marked `extend: false` must not outlive its TTL (CLDMV/digby#165): not through
 * `cache.ttl.min`, not as a stale copy, not through early refresh, and it pushes out no good answer that has not run out. The
 * same answer without the mark is the control of each row.
 */

import { describe, expect, it } from "vitest";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createUpstream } from "../../src/lib/upstream.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { CLASS, TYPE, zeroStats } from "../helpers/reply-fixtures.mjs";
import { down, env, follow, hosted, lan, once, settle, short } from "../helpers/s7b-env.mjs";
import { alias, host, indexOf, part, recA, recCname, recNsec, recSoa } from "../helpers/s3-zones.mjs";
import { make, NAME } from "../helpers/x6-env.mjs";

/** The answer with the mark, or as it is. */
const marking = (marked, answer) => (marked ? { ...answer, extend: false } : answer);

/** A resolver whose one address says which call brought it: `10.0.20.<call>`. */
const address =
	(marked, ttl = 60) =>
	(question, options, n) =>
		marking(marked, part({ answers: [recA(question.name, `10.0.20.${n}`, ttl)] }));

const policy = (over = {}) => ({ rrl: { rate: 0 }, ...over });

/** An engine that has asked `NAME` once. */
async function asked(marked, { ttl = 60, over = {}, answers = address(marked, ttl) } = {}) {
	const api = await env({ answers, policy: policy(over) });
	await once(api, { name: NAME });
	return api;
}

/** The reply's TTL of its first answer. */
const ttlOf = (api) => Number(api.last().answers[0].split(" ")[1]);

describe("an answer that must not outlive its TTL", () => {
	it("is SERVFAIL, with no old address, when the call after its TTL fails; unmarked it is served stale", async () => {
		const [marked, plain] = [await asked(true), await asked(false)];
		for (const api of [marked, plain]) api.clock.advance(61_000);
		expect(await once(marked, { name: NAME }, lan(), down)).toMatch(/^2 /);
		expect(marked.last().answers).toEqual([]);
		expect(await once(plain, { name: NAME }, lan(), down)).toBe("0 [3] 10.0.20.1");
		expect(ttlOf(plain)).toBe(30);
	});

	it("is not raised to cache.ttl.min", async () => {
		const over = { cache: { ttl: { min: 3600 } } };
		const [marked, plain] = [await asked(true, { over }), await asked(false, { over })];
		for (const api of [marked, plain]) api.clock.advance(30_000);
		for (const api of [marked, plain]) expect(await once(api, { name: NAME })).toBe("0 [] 10.0.20.1");
		expect([marked.calls.length, plain.calls.length]).toEqual([1, 1]);
		for (const api of [marked, plain]) api.clock.advance(31_000);
		expect(await once(marked, { name: NAME }, lan(), down)).toMatch(/^2 /);
		expect([await once(plain, { name: NAME }, lan(), down), plain.calls.length]).toEqual(["0 [] 10.0.20.1", 1]);
	});

	it("gives nothing at stale.wait while its call hangs, and SERVFAIL at the deadline", async () => {
		const [marked, plain] = [await asked(true), await asked(false)];
		for (const api of [marked, plain]) {
			api.clock.advance(61_000);
			api.ask({ name: NAME });
			api.clock.advance(1800);
			await settle();
		}
		expect([marked.channel.sent.length, plain.channel.sent.length]).toEqual([1, 2]);
		expect(short(plain.last())).toBe("0 [3] 10.0.20.1");
		marked.clock.advance(2200);
		await settle();
		expect([marked.channel.sent.length, marked.last().rcode, marked.last().answers]).toEqual([2, 2, []]);
	});

	for (const [what, rcode] of [
		["no such name", 3],
		["no such type", 0]
	]) {
		it(`holds for ${what} as for an address`, async () => {
			const none = (marked) => () => marking(marked, part({ rcode, authorities: [recSoa("example.com.", 60)] }));
			const [marked, plain] = [await asked(true, { answers: none(true) }), await asked(false, { answers: none(false) })];
			for (const api of [marked, plain]) api.clock.advance(30_000);
			await once(marked, { name: NAME });
			expect([marked.calls.length, marked.last().rcode]).toEqual([1, rcode]);
			for (const api of [marked, plain]) api.clock.advance(31_000);
			await once(marked, { name: NAME }, lan(), down);
			expect([marked.last().rcode, marked.last().authorities]).toEqual([2, []]);
			await once(plain, { name: NAME }, lan(), down);
			expect([plain.last().rcode, plain.last().authorities.length]).toEqual([rcode, 1]);
		});
	}

	it("ends a marked no with the first of its records, not only with its SOA", async () => {
		const none = (marked) => () => marking(marked, part({ rcode: 3, authorities: [recSoa("example.com.", 60), recNsec("example.com.", "z.example.com.", [1], 10)] }));
		const [marked, plain] = [await asked(true, { answers: none(true) }), await asked(false, { answers: none(false) })];
		for (const api of [marked, plain]) api.clock.advance(11_000);
		await once(marked, { name: NAME }, lan(), down);
		expect([marked.last().rcode, marked.calls.length]).toEqual([2, 2]);
		await once(plain, { name: NAME }, lan(), down);
		expect([plain.last().rcode, plain.calls.length]).toEqual([3, 1]);
	});

	it("is served from the cache within its TTL, each TTL its own less the age", async () => {
		const api = await asked(true);
		api.clock.advance(20_000);
		expect([await once(api, { name: NAME }), ttlOf(api), api.calls.length]).toEqual(["0 [] 10.0.20.1", 40, 1]);
	});

	it("takes the place of an older stale copy, which does not come back when it has run out", async () => {
		const first = (question, options, n) => marking(n > 1, part({ answers: [recA(question.name, `10.0.20.${n}`, 60)] }));
		const api = await asked(false, { answers: first });
		api.clock.advance(61_000);
		expect(await once(api, { name: NAME })).toBe("0 [] 10.0.20.2");
		api.clock.advance(61_000);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
		expect(api.last().answers).toEqual([]);
	});

	it("answers both of two queries that waited for it, and is not served to a later one", async () => {
		const api = await env({ answers: address(true), policy: policy() });
		api.ask({ name: NAME });
		api.ask({ name: NAME });
		await api.pump();
		expect([api.calls.length, api.replies().map(short)]).toEqual([1, ["0 [] 10.0.20.1", "0 [] 10.0.20.1"]]);
		api.clock.advance(61_000);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
	});

	it("takes the place of an answer our zones no longer allow, so that not every question goes outside until that one runs out", async () => {
		const zones = [hosted("example.com.", { "hop.example.com.": host("10.0.10.20") })];
		const api = await env({ zones, answers: (question, options, n) => marking(n > 1, follow(options, question.name, "hop.example.com.")), policy: policy() });
		// kept cut at our own name, and good only while that is ours
		expect(await once(api, { name: "www.example.net." })).toBe("0 [] hop.example.com. 10.0.10.20");
		api.push(indexOf([]));
		for (let i = 0; i < 3; i++) expect(await once(api, { name: "www.example.net." })).toBe("0 [] hop.example.com. 203.0.113.7");
		expect(api.calls).toHaveLength(2);
	});

	for (const marked of [true, false]) {
		it(`${marked ? "does not serve" : "serves stale"} the part of a chain past its TTL, ${marked ? "marked" : "unmarked"}`, async () => {
			const zones = [hosted("example.com.", { "hop.example.com.": alias("end.example.org.") })];
			const answers = (question, options) =>
				question.name === "www.example.net."
					? follow(options, question.name, "hop.example.com.")
					: marking(marked, part({ answers: [recA(question.name, "203.0.113.9", 60)] }));
			const api = await env({ zones, answers, policy: policy() });
			expect(await once(api, { name: "www.example.net." })).toBe("0 [] hop.example.com. end.example.org. 203.0.113.9");
			api.clock.advance(61_000);
			const reply = await once(api, { name: "www.example.net." }, lan(), down);
			expect([api.last().rcode, reply.includes("203.0.113.9")]).toEqual(marked ? [2, false] : [0, true]);
		});
	}
});

describe("early refresh and a marked answer", () => {
	/** Ask at each of these seconds. */
	const hits = (api, ...at) => {
		for (const seconds of at) {
			api.to(seconds);
			api.hit();
		}
	};

	for (const marked of [true, false]) {
		it(`${marked ? "never asks a marked entry again early" : "asks the same answer again when it is not marked"}`, async () => {
			const api = await make({ answers: address(marked) });
			await api.fill();
			hits(api, 10, 20, 57);
			expect([api.calls.length, api.prefetch().started]).toEqual(marked ? [1, 0] : [2, 1]);
		});
	}

	it("keeps the live unmarked entry when the refresh brings a marked answer, until it has run out", async () => {
		const api = await make({ answers: (question, options, n) => address(n > 1, 100)(question, options, n) });
		await api.fill();
		hits(api, 10, 20, 95);
		expect(api.prefetch().started).toBe(1);
		await api.release();
		expect(api.hit()).toBe("10.0.20.1");
		// not kept, so it counts as a refresh that brought nothing: no other one for a while
		expect(api.prefetch()).toEqual({ started: 1, failed: 1, skipped: 0 });
		api.to(101);
		expect(await once(api, { name: NAME })).toBe("0 [] 10.0.20.3");
		api.to(202);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
	});
});

describe("the cache with a marked answer", () => {
	const A = (value, ttl = 60) => ({ name: NAME, type: TYPE.A, class: CLASS.IN, ttl, data: { address: value } });
	const answer = (marked, value, ttl) => marking(marked, { rcode: 0, answers: [A(value, ttl)], authorities: [], authenticated: false, next: null });
	const INFO = Object.freeze({ name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false });
	const KEY = cacheKey(INFO);

	function made(over = {}) {
		const stats = zeroStats();
		const clock = createClock();
		const given = readPolicy(over);
		const cache = createCache({ clock, policy: given, reply: createReply({ wire, stats }), format: wire.record.format, stats });
		return { clock, cache };
	}
	const kept = (cache) => cache.lookup(KEY)?.entry.answer.answers[0].data.address ?? null;

	it("puts no marked answer over an unmarked one that has not run out, and does so afterwards", () => {
		const { clock, cache } = made();
		cache.put(KEY, INFO, answer(false, "10.0.20.1"));
		clock.advance(10_000);
		expect(cache.keeps(KEY, INFO, answer(true, "10.0.20.2"))).toBe(false);
		expect(cache.put(KEY, INFO, answer(true, "10.0.20.2")).answer.answers[0].data.address).toBe("10.0.20.2");
		expect(kept(cache)).toBe("10.0.20.1");
		clock.advance(50_000);
		expect(cache.keeps(KEY, INFO, answer(true, "10.0.20.3"))).toBe(true);
		cache.put(KEY, INFO, answer(true, "10.0.20.3"));
		expect(kept(cache)).toBe("10.0.20.3");
	});

	it("puts a marked answer over a live one that no longer holds, and not while it holds", () => {
		const { cache } = made();
		cache.put(KEY, INFO, { rcode: 0, answers: [recCname(NAME, "hop.example.com.", 60)], authorities: [], authenticated: false, next: "hop.example.com." });
		const call = (ours) => ({ asked: null, zones: {}, stop: () => ours });
		const isMarked = () => cache.lookup(KEY).entry.answer.extend === false;
		expect(cache.keeps(KEY, INFO, answer(true, "10.0.20.2"), call(true))).toBe(false);
		cache.put(KEY, INFO, answer(true, "10.0.20.2"), call(true));
		expect(isMarked()).toBe(false);
		expect(cache.keeps(KEY, INFO, answer(true, "10.0.20.2"), call(false))).toBe(true);
		cache.put(KEY, INFO, answer(true, "10.0.20.2"), call(false));
		expect(isMarked()).toBe(true);
	});

	it("replaces a marked or unmarked answer with an unmarked one as before", () => {
		const { cache } = made();
		cache.put(KEY, INFO, answer(true, "10.0.20.1"));
		cache.put(KEY, INFO, answer(false, "10.0.20.2"));
		expect(kept(cache)).toBe("10.0.20.2");
		cache.put(KEY, INFO, answer(false, "10.0.20.3"));
		expect(kept(cache)).toBe("10.0.20.3");
	});

	it("does not bring an expired marked entry back under a longer window, and removes it on use", () => {
		const { clock, cache } = made({ stale: { window: 100 } });
		cache.put(KEY, INFO, answer(true, "10.0.20.1"));
		clock.advance(61_000);
		cache.configure(readPolicy({ stale: { window: 172800 } }));
		expect([cache.size().entries, cache.dump().entries]).toEqual([1, []]);
		expect(cache.lookup(KEY, { touch: false })).toBe(null);
		expect(cache.size().entries).toBe(1);
		expect(cache.lookup(KEY)).toBe(null);
		expect(cache.size().entries).toBe(0);
	});

	it("is not stale when it runs out between the two looks at the clock; unmarked it is", () => {
		const states = [true, false].map((marked) => {
			const { clock, cache } = made();
			const cut = marking(marked, { rcode: 0, answers: [recCname(NAME, "hop.example.com.", 60)], authorities: [], authenticated: false, next: "hop.example.com." });
			cache.put(KEY, INFO, cut);
			clock.advance(59_999);
			const stop = () => {
				clock.advance(2);
				return true;
			};
			return cache.lookup(KEY, { stop, touch: false })?.state ?? null;
		});
		expect(states).toEqual([null, "stale"]);
	});

	it("shows nothing of the mark in a dump", () => {
		const [marked, plain] = [made(), made()];
		marked.cache.put(KEY, INFO, answer(true, "10.0.20.1"));
		plain.cache.put(KEY, INFO, answer(false, "10.0.20.1"));
		expect(marked.cache.dump()).toEqual(plain.cache.dump());
	});
});

describe("the way to the resolver", () => {
	it("hands a marked answer through as it is", async () => {
		const marked = Object.freeze({ ...part({ answers: [recA(NAME, "10.0.20.1", 60)] }), extend: false });
		const leaves = { resolve: async () => marked, listeners: { set: async () => {}, own: () => () => false } };
		const up = createUpstream({ reach: () => leaves, apart: (fn) => fn(), now: () => 0 });
		expect(await up.resolve({ name: NAME, type: TYPE.A, class: CLASS.IN }, {})).toBe(marked);
	});
});
