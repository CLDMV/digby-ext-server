/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/cache.test.vitest.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview S5 rows 5.2, 5.10, 5.11, 5.17, 5.19, 5.21, 5.22 and 5.23, and the cost of a hit: the answer cache of
 * section 8, its lifetimes, its size, flush and dump, and the body made on first use.
 */

import { readFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { CLASS, TYPE, a, zeroStats } from "../helpers/reply-fixtures.mjs";

const MIB = 1024 * 1024;

function cname(name, target, ttl = 300) {
	return { name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } };
}

function soaOf(name, ttl, minimum) {
	return {
		name,
		type: TYPE.SOA,
		class: CLASS.IN,
		ttl,
		data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum }
	};
}

function answerOf(answers, over = {}) {
	return { rcode: 0, answers, authorities: [], authenticated: false, next: null, ...over };
}

function infoOf(over = {}) {
	return { name: "www.example.net.", type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false, ...over };
}

function make(policy, reply) {
	const stats = zeroStats();
	const clock = createClock();
	const given = readPolicy(policy);
	const made = reply ?? createReply({ wire, stats });
	const cache = createCache({ clock, policy: given, reply: made, format: wire.record.format, stats });
	return { stats, clock, cache, policy: given };
}

/** Keep one answer under its key and give back the entry and the key. */
function put(env, over, answer) {
	const info = infoOf(over);
	const key = cacheKey(info);
	return { key, info, entry: env.cache.put(key, info, answer) };
}

describe("S5 cache: lifetimes (row 5.2)", () => {
	it("5.2 data lives for the lowest TTL in the answer", () => {
		const env = make();
		const { entry, key } = put(env, {}, answerOf([cname("www.example.net.", "host.example.net.", 300), a("host.example.net.", "10.0.10.7", 120)]));
		expect(entry.expires - entry.stored).toBe(120_000);
		env.clock.advance(119_000);
		expect(env.cache.fresh(key)).toBe(entry);
		env.clock.advance(1_000);
		expect(env.cache.fresh(key)).toBeNull();
	});

	it("5.2 data is held within cache.ttl.min and cache.ttl.max", () => {
		const high = make({ cache: { ttl: { max: 60 } } });
		expect(put(high, {}, answerOf([a("www.example.net.", "10.0.10.7", 9000)])).entry.expires - high.clock.now()).toBe(60_000);
		const low = make({ cache: { ttl: { min: 100 } } });
		expect(put(low, {}, answerOf([a("www.example.net.", "10.0.10.7", 30)])).entry.expires - low.clock.now()).toBe(100_000);
	});

	it("5.2 NXDOMAIN and NODATA with a SOA live for min(SOA ttl, MINIMUM), at most cache.negative.max", () => {
		const env = make();
		const nx = put(env, {}, answerOf([], { rcode: 3, authorities: [soaOf("example.net.", 900, 300)] }));
		expect(nx.entry.expires - nx.entry.stored).toBe(300_000);
		const nodata = put(env, { name: "a.example.net." }, answerOf([], { authorities: [soaOf("example.net.", 120, 3600)] }));
		expect(nodata.entry.expires - nodata.entry.stored).toBe(120_000);
		const capped = make({ cache: { negative: { max: 100 } } });
		const long = put(capped, {}, answerOf([], { rcode: 3, authorities: [soaOf("example.net.", 3600, 3600)] }));
		expect(long.entry.expires - long.entry.stored).toBe(100_000);
	});

	it("5.2 a negative answer without a SOA is not cached", () => {
		const env = make();
		const nx = put(env, {}, answerOf([], { rcode: 3 }));
		const nodata = put(env, { name: "b.example.net." }, answerOf([]));
		expect(env.cache.size().entries).toBe(0);
		expect(env.cache.fresh(nx.key)).toBeNull();
		expect(nodata.entry.answer.rcode).toBe(0);
	});

	it("5.2 an answer with TTL 0 is not cached, and its entry still comes back", () => {
		const env = make();
		const { entry } = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 0)]));
		expect(entry.answer.answers).toHaveLength(1);
		expect(env.cache.size()).toEqual({ entries: 0, size: 0 });
	});

	it("5.2 an ANY answer with records is data, and one with none and a SOA is negative", () => {
		const env = make();
		const data = put(env, { type: TYPE.ANY }, answerOf([a("www.example.net.", "10.0.10.7", 77)]));
		expect(data.entry.expires - data.entry.stored).toBe(77_000);
		const none = put(env, { type: TYPE.ANY, name: "n.example.net." }, answerOf([], { authorities: [soaOf("example.net.", 50, 40)] }));
		expect(none.entry.expires - none.entry.stored).toBe(40_000);
	});

	it("5.2 a failure is kept for cache.failure seconds, and never replaces an older good entry", () => {
		const env = make();
		const info = infoOf();
		const key = cacheKey(info);
		const failed = env.cache.fail(key, info, { code: 22 });
		expect(failed.expires - failed.stored).toBe(5_000);
		expect(env.cache.lookup(key).state).toBe("failure");
		env.clock.advance(5_000);
		expect(env.cache.lookup(key)).toBeNull();
		const longer = make({ cache: { failure: 20 } });
		const again = longer.cache.fail(key, info, null);
		expect(again.expires - again.stored).toBe(20_000);

		const good = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 60)]));
		env.clock.advance(61_000);
		const kept = env.cache.fail(good.key, good.info, { code: 22 });
		expect(kept).toBe(good.entry);
		expect(kept.retry).toBe(env.clock.now() + 30_000);
		expect(env.cache.lookup(good.key).state).toBe("stale");
	});

	it("5.2 an answer whose TTL or SOA minimum is not a finite number is not cached", () => {
		const env = make();
		const nan = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", Number.NaN)]));
		const noMinimum = put(env, { name: "c.example.net." }, answerOf([], { rcode: 3, authorities: [{ ...soaOf("example.net.", 60, 0), data: { ...soaOf("a", 1, 0).data, minimum: undefined } }] }));
		expect(env.cache.size().entries).toBe(0);
		expect(env.cache.fresh(nan.key)).toBeNull();
		expect(noMinimum.entry.answer.rcode).toBe(3);
	});

	it("8.1 an answer that can't be kept leaves the older entry as it was", () => {
		const env = make();
		const first = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 60)]));
		env.clock.advance(61_000);
		const broken = answerOf([], { rcode: 3, authorities: [{ name: "example.net.", type: TYPE.SOA, class: CLASS.IN, ttl: 60 }] });
		expect(() => env.cache.put(first.key, first.info, broken)).toThrow();
		const found = env.cache.lookup(first.key, { touch: false });
		expect(found.state).toBe("stale");
		expect(found.entry).toBe(first.entry);
		expect(env.cache.size().entries).toBe(1);
	});

	it("5.2 a good copy is stale inside stale.window, and gone after it or when stale.enabled is false", () => {
		const env = make({ stale: { window: 100 } });
		const { key } = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 60)]));
		env.clock.advance(60_000);
		expect(env.cache.lookup(key).state).toBe("stale");
		env.clock.advance(99_999);
		expect(env.cache.lookup(key, { touch: false }).state).toBe("stale");
		env.clock.advance(1);
		expect(env.cache.lookup(key)).toBeNull();
		expect(env.cache.size().entries).toBe(0);

		const off = make({ stale: { enabled: false } });
		const kept = put(off, {}, answerOf([a("www.example.net.", "10.0.10.7", 60)]));
		off.clock.advance(60_000);
		expect(off.cache.lookup(kept.key)).toBeNull();
	});
});

describe("S5 cache: what an entry holds (rows 5.17, 5.19, 5.21)", () => {
	it("5.17 an answer with next is stored as returned, for its lowest TTL", () => {
		const env = make();
		const returned = answerOf([cname("app.example.net.", "host.new.example.com.", 60), a("app.example.net.", "203.0.113.7", 300)], {
			next: "host.new.example.com."
		});
		const before = structuredClone(returned);
		const { entry } = put(env, { name: "app.example.net." }, returned);
		expect(entry.answer).toBe(returned);
		expect(returned).toEqual(before);
		expect(entry.answer.next).toBe("host.new.example.com.");
		expect(entry.expires - entry.stored).toBe(60_000);
	});

	it("5.19 NXDOMAIN with a SOA minimum of 3,600 behind a CNAME of 60 is kept for 60 s", () => {
		const env = make();
		const { entry } = put(
			env,
			{ name: "alias.example.net." },
			answerOf([cname("alias.example.net.", "gone.example.net.", 60)], { rcode: 3, authorities: [soaOf("example.net.", 3600, 3600)] })
		);
		expect(entry.expires - entry.stored).toBe(60_000);
	});

	it("5.21 targets and last: a CNAME question, an ANY question, an NXDOMAIN without CNAMEs, and one behind two", () => {
		const env = make();
		const link = [cname("www.example.net.", "Host.Example.NET."), cname("host.example.net.", "deep.example.net.")];
		const cnameQuestion = put(env, { type: TYPE.CNAME }, answerOf([link[0]])).entry;
		expect(cnameQuestion.targets).toEqual([]);
		expect(cnameQuestion.last).toBe("www.example.net.");
		const anyQuestion = put(env, { type: TYPE.ANY, name: "any.example.net." }, answerOf(link)).entry;
		expect(anyQuestion.targets).toEqual([]);
		expect(anyQuestion.last).toBe("any.example.net.");
		const plain = put(env, { name: "gone.example.net." }, answerOf([], { rcode: 3, authorities: [soaOf("example.net.", 60, 60)] })).entry;
		expect(plain.targets).toEqual([]);
		expect(plain.last).toBe("gone.example.net.");
		const two = put(env, {}, answerOf([...link, a("deep.example.net.", "10.0.10.7")])).entry;
		expect(two.targets).toEqual(["host.example.net.", "deep.example.net."]);
		expect(two.last).toBe("deep.example.net.");
	});

	it("8.1 the body is made on first use from the answer alone, and is the same object afterwards", () => {
		const env = make();
		const returned = answerOf([a("www.example.net.", "10.0.10.7", 120)]);
		const before = structuredClone(returned);
		const { entry } = put(env, {}, returned);
		expect(entry.body).toBeNull();
		const body = env.cache.body(entry);
		expect(env.cache.body(entry)).toBe(body);
		expect(returned).toEqual(before);
		const decoded = wire.decode(body.bytes);
		expect(decoded.questions[0].name).toBe("www.example.net.");
		expect(decoded.answers).toHaveLength(1);
		expect(body.records).toEqual({ answers: 1, authorities: 0, additionals: 0 });
		expect(body.aa).toBe(false);
		expect(body.rcode).toBe(0);
		expect(body.limit).toEqual({ kind: "answer", name: "www.example.net." });
	});

	it("8.1 NODATA behind a CNAME is a negative answer: its lifetime, its limit and its rcode", () => {
		const env = make();
		const { entry } = put(
			env,
			{ name: "alias.example.net." },
			answerOf([cname("alias.example.net.", "plain.example.net.", 90)], { authorities: [soaOf("example.net.", 600, 600)] })
		);
		expect(entry.expires - entry.stored).toBe(90_000);
		const body = env.cache.body(entry);
		expect(body.rcode).toBe(0);
		expect(body.limit).toEqual({ kind: "nodata", name: "example.net." });
	});

	it("8.1 a negative body names the SOA owner as its limit, and carries the rcode", () => {
		const env = make();
		const { entry } = put(env, { name: "gone.example.net." }, answerOf([], { rcode: 3, authorities: [soaOf("example.net.", 60, 60)] }));
		const body = env.cache.body(entry);
		expect(body.rcode).toBe(3);
		expect(body.limit).toEqual({ kind: "nxdomain", name: "example.net." });
		const nodata = put(env, { name: "nd.example.net." }, answerOf([], { authorities: [soaOf("example.net.", 60, 60)] })).entry;
		expect(env.cache.body(nodata).limit).toEqual({ kind: "nodata", name: "example.net." });
	});
});

describe("S5 cache: size (rows 5.10, 5.23)", () => {
	it("5.10 past cache.size the oldest use goes first, a used entry stays, and the size stays under the limit", () => {
		const env = make({ cache: { size: MIB } });
		const keys = [];
		for (let i = 0; i < 800; i++) {
			const name = `n${i}.example.net.`;
			const { key } = put(env, { name }, answerOf([a(name, "10.0.10.7", 3600)]));
			keys.push(key);
		}
		expect(env.cache.size().entries).toBe(800);
		expect(env.cache.fresh(keys[0])).not.toBeNull();
		for (let i = 800; i < 1200; i++) {
			const name = `n${i}.example.net.`;
			put(env, { name }, answerOf([a(name, "10.0.10.7", 3600)]));
		}
		expect(env.cache.size().size).toBeLessThanOrEqual(MIB);
		expect(env.cache.size().entries).toBeLessThan(1200);
		expect(env.cache.fresh(keys[0], { touch: false })).not.toBeNull();
		expect(env.cache.fresh(keys[1], { touch: false })).toBeNull();
		expect(env.cache.fresh(cacheKey(infoOf({ name: "n1199.example.net." })), { touch: false })).not.toBeNull();
	});

	it("5.10 a smaller cache.size evicts at once", () => {
		const env = make({ cache: { size: 4 * MIB } });
		for (let i = 0; i < 3000; i++) put(env, { name: `n${i}.example.net.` }, answerOf([a(`n${i}.example.net.`, "10.0.10.7", 3600)]));
		expect(env.cache.size().size).toBeGreaterThan(2 * MIB);
		env.cache.configure(readPolicy({ cache: { size: MIB } }));
		expect(env.cache.size().size).toBeLessThanOrEqual(MIB);
	});

	it("5.10 an entry larger than the whole cache is not kept, and pushes nothing else out", () => {
		const env = make({ cache: { size: MIB } });
		for (let i = 0; i < 50; i++) put(env, { name: `n${i}.example.net.` }, answerOf([a(`n${i}.example.net.`, "10.0.10.7", 3600)]));
		const many = Array.from({ length: 6000 }, (_, i) => a("big.example.net.", `10.${(i >> 8) & 255}.${i & 255}.1`, 3600));
		const big = put(env, { name: "big.example.net." }, answerOf(many));
		expect(big.entry.answer.answers).toHaveLength(6000);
		expect(env.cache.size().entries).toBe(50);
		expect(env.cache.fresh(big.key, { touch: false })).toBeNull();
	});

	// The formula of section 21.4 with clause 9, worked out by hand. The name "www.example.net." is 16 characters: 40 + 2 x 16 = 72.
	// A record is 160, its owner's name, and what its data holds: a string 40 + 2 x its length, a byte array 256 (384 over 64
	// octets) + its length, a list 200 + 16 per item, any other object 40 + 16 per field. The plain numbers in `data` are in the 160.
	const entryOf = (key, records) => 900 + 2 * key.length + records;
	const one = (answers, over = {}) => {
		const env = make();
		const { entry, key } = put(env, {}, answerOf(answers, over));
		return { env, entry, key };
	};

	it("5.23 an A record: 160 + 72 for its name + 58 for the address, by hand 290", () => {
		const { entry, key } = one([a("www.example.net.", "10.0.10.7", 300)]);
		expect(entry.size).toBe(entryOf(key, 290));
		expect(entry.size).toBe(900 + 2 * key.length + 290);
	});

	it("5.23 a CNAME record: 160 + 72 + 74 for the target = 306", () => {
		const { entry, key } = one([cname("www.example.net.", "host.example.net.", 300)], { next: "host.example.net." });
		expect(entry.size).toBe(entryOf(key, 306));
	});

	it("5.23 a TXT record of two strings of 5 and 70 octets: 160 + 72 + a list of 200 + 2 x 16 + (256 + 5) + (384 + 70) = 1,179", () => {
		const txt = { name: "www.example.net.", type: TYPE.TXT, class: CLASS.IN, ttl: 300, data: { strings: [new Uint8Array(5), new Uint8Array(70)] } };
		const { entry, key } = one([txt]);
		expect(entry.size).toBe(entryOf(key, 1179));
	});

	it("5.23 an NSEC record: 160 + 72 + 68 for the next name + a list of 200 + 3 x 16 = 548", () => {
		const nsec = { name: "www.example.net.", type: 47, class: CLASS.IN, ttl: 300, data: { next: "b.example.net.", types: [1, 28, 46] } };
		const { entry, key } = one([nsec]);
		expect(entry.size).toBe(entryOf(key, 548));
	});

	it("5.23 an SVCB record: 160 + 72 + 72 for the target + a list of 200 + 16 holding an object of 40 + 2 x 16 with 48 for the key and a list of 200 + 2 x 16 of two strings of 44 = 960", () => {
		const svcb = {
			name: "www.example.net.",
			type: 64,
			class: CLASS.IN,
			ttl: 300,
			data: { priority: 1, target: "svc.example.net.", params: [{ key: "alpn", value: ["h2", "h3"] }] }
		};
		const { entry, key } = one([svcb]);
		expect(entry.size).toBe(entryOf(key, 960));
	});

	it("5.23 the records of the authority section count the same, and the body is added when it is made, a SERVFAIL body included", () => {
		const records = [a("www.example.net.", "10.0.10.7", 300), a("www.example.net.", "10.0.10.8", 300), a("www.example.net.", "10.0.10.9", 300)];
		const { env, entry, key } = one(records, { authorities: [soaOf("example.net.", 300, 300)] });
		// three A records of 290, and the SOA: 160 + "example.net." (12 characters) + mname (16) + rname "hostmaster.example.net." (23)
		const soaRecord = 160 + (40 + 2 * 12) + (40 + 2 * 16) + (40 + 2 * 23);
		expect(entry.size).toBe(entryOf(key, 3 * 290 + soaRecord));
		expect(env.cache.size().size).toBe(entry.size);
		const body = env.cache.body(entry);
		expect(env.cache.size().size).toBe(entry.size);
		expect(entry.size).toBe(entryOf(key, 3 * 290 + soaRecord) + body.bytes.length);

		const big = make();
		const many = Array.from({ length: 5000 }, (_, i) => a("www.example.net.", `10.${(i >> 8) & 255}.${i & 255}.1`, 60));
		const huge = put(big, {}, answerOf(many));
		const bare = huge.entry.size;
		expect(bare).toBeGreaterThan(1_000_000);
		const servfail = big.cache.body(huge.entry);
		expect(servfail.rcode).toBe(2);
		expect(big.cache.size().size).toBe(bare + servfail.bytes.length);
	});

	it("5.23 a body made later that takes the cache over its limit pushes out the oldest entry", () => {
		const env = make({ cache: { size: MIB } });
		// every record the same shape, so every entry counts 900 + 2 x key + 286 per record exactly
		const list = (count) => Array.from({ length: count }, () => a("t.example.net.", "10.0.10.7", 3600));
		const first = put(env, { name: "first.example.net." }, answerOf(list(1500)));
		const second = put(env, { name: "second.example.net." }, answerOf(list(1500)));
		const room = MIB - env.cache.size().size;
		const key = cacheKey(infoOf({ name: "third.example.net." }));
		// leave 5,000 octets, less than the body of the answer
		const count = Math.floor((room - 900 - 2 * key.length - 5000) / 286);
		const third = put(env, { name: "third.example.net." }, answerOf(list(count)));
		const before = env.cache.size();
		expect(before.entries).toBe(3);
		expect(before.size).toBeLessThan(MIB);
		expect(MIB - before.size).toBeLessThan(5000 + 286);
		const body = env.cache.body(third.entry);
		expect(before.size + body.bytes.length).toBeGreaterThan(MIB);
		expect(env.cache.fresh(first.key, { touch: false })).toBeNull();
		expect(env.cache.fresh(second.key, { touch: false })).not.toBeNull();
		expect(env.cache.fresh(third.key, { touch: false })).toBe(third.entry);
		expect(env.cache.size().size).toBeLessThanOrEqual(MIB);
	});
});

describe("S5 cache: an answer the codec can't encode", () => {
	it("8.2 is dropped when its copy is looked for after it expired, and the lookup throws nothing", () => {
		const real = createReply({ wire, stats: zeroStats() });
		const env = make({}, {
			...real,
			body(question, result) {
				if (result.rcode !== 2) throw new Error("cannot encode");
				return real.body(question, result);
			}
		});
		const { key } = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 60)]));
		env.clock.advance(61_000);
		expect(env.cache.lookup(key)).toBeNull();
		expect(env.cache.size().entries).toBe(0);
		expect(env.stats.fault).toBe(1);
	});

	it("8.1 a negative answer whose SOA minimum is below zero is not kept", () => {
		const env = make();
		const { entry } = put(env, {}, answerOf([], { rcode: 3, authorities: [soaOf("example.net.", 60, -5)] }));
		expect(entry.answer.rcode).toBe(3);
		expect(env.cache.size().entries).toBe(0);
	});
});

describe("S5 cache: an answer that is too large (row 5.22)", () => {
	it("5.22 becomes a SERVFAIL body, encoded once, kept until the entry expires, and never kept as stale", () => {
		const stats = zeroStats();
		const clock = createClock();
		const real = createReply({ wire, stats });
		const seen = [];
		const reply = {
			...real,
			body(question, result) {
				seen.push(result.answers.length);
				return real.body(question, result);
			}
		};
		const cache = createCache({ clock, policy: readPolicy(), reply, format: wire.record.format, stats });
		const many = Array.from({ length: 5000 }, (_, i) => a("www.example.net.", `10.${(i >> 8) & 255}.${i & 255}.1`, 60));
		const info = infoOf();
		const key = cacheKey(info);
		const entry = cache.put(key, info, answerOf(many));
		expect(cache.fresh(key, { touch: false })).toBe(entry);
		const bodies = new Set();
		for (let i = 0; i < 10; i++) bodies.add(cache.body(cache.fresh(key)));
		expect(bodies.size).toBe(1);
		const [body] = [...bodies];
		expect(stats.oversize).toBe(1);
		expect(seen.filter((count) => count === 5000)).toHaveLength(1);
		expect(body.rcode).toBe(2);
		expect(body.records).toEqual({ answers: 0, authorities: 0, additionals: 0 });
		expect(wire.decode(body.bytes).answers).toHaveLength(0);
		clock.advance(60_000);
		expect(cache.lookup(key)).toBeNull();
	});
});

describe("S5 cache: flush and dump (row 5.11)", () => {
	function fill(env) {
		const names = ["example.net.", "a.example.net.", "www.a.example.net.", "b.example.net.", "badexample.net.", "x.example.org."];
		for (const name of names) {
			put(env, { name }, answerOf([a(name, "10.0.10.7", 3600)]));
			put(env, { name, view: "guest", lan: false }, answerOf([a(name, "10.0.10.8", 3600)]));
		}
		return names;
	}

	it("5.11 flush by name takes that name in every view, type and route, and nothing under it", () => {
		const env = make();
		fill(env);
		expect(env.cache.flush({ name: "example.net." })).toEqual({ removed: 2 });
		expect(env.cache.size().entries).toBe(10);
	});

	it("5.11 flush with below takes the name and everything under it, and not a name that only ends the same", () => {
		const env = make();
		fill(env);
		expect(env.cache.flush({ name: "example.net.", below: true })).toEqual({ removed: 8 });
		expect(env.cache.fresh(cacheKey(infoOf({ name: "badexample.net." })), { touch: false })).not.toBeNull();
		expect(env.cache.fresh(cacheKey(infoOf({ name: "x.example.org." })), { touch: false })).not.toBeNull();
		expect(env.cache.size().entries).toBe(4);
	});

	it("5.11 flush by view, by name and view, and with nothing given", () => {
		const env = make();
		fill(env);
		expect(env.cache.flush({ view: "guest" })).toEqual({ removed: 6 });
		expect(env.cache.flush({ view: "lan", name: "a.example.net.", below: true })).toEqual({ removed: 2 });
		expect(env.cache.size().entries).toBe(4);
		expect(env.cache.flush()).toEqual({ removed: 4 });
		expect(env.cache.size()).toEqual({ entries: 0, size: 0 });
	});

	it("5.11 the root with below takes everything", () => {
		const env = make();
		fill(env);
		expect(env.cache.flush({ name: ".", below: true })).toEqual({ removed: 12 });
	});

	it("5.11 dump over 3 pages gives every entry once, and each entry's fields", () => {
		const env = make();
		const route = "z.example.net.#abc";
		put(env, { name: "a.example.net." }, answerOf([a("a.example.net.", "10.0.10.7", 100)]));
		put(env, { name: "b.example.net.", route, view: "guest", lan: false }, answerOf([cname("b.example.net.", "c.example.net.", 50)], { next: "c.example.net." }));
		for (const name of ["c", "d", "e", "f", "g"]) put(env, { name: `${name}.example.net.` }, answerOf([a(`${name}.example.net.`, "10.0.10.7", 100)]));
		const seen = [];
		let after;
		let pages = 0;
		do {
			const page = env.cache.dump({ after, limit: 3 });
			pages++;
			seen.push(...page.entries);
			after = page.next ?? undefined;
		} while (after !== undefined);
		expect(pages).toBe(3);
		expect(seen.map((entry) => entry.name)).toEqual(["a", "b", "c", "d", "e", "f", "g"].map((n) => `${n}.example.net.`));
		expect(seen[0]).toEqual({
			name: "a.example.net.",
			type: TYPE.A,
			view: "lan",
			lan: true,
			route: null,
			rcode: 0,
			remaining: 100,
			stale: false,
			next: null,
			records: [wire.record.format(a("a.example.net.", "10.0.10.7", 100))]
		});
		expect(seen[1]).toMatchObject({ view: "guest", lan: false, route, next: "c.example.net.", remaining: 50 });
		env.clock.advance(51_000);
		const later = env.cache.dump({ limit: 2 }).entries;
		expect(later[1]).toMatchObject({ name: "b.example.net.", remaining: 0, stale: true });
	});

	it("5.11 dump leaves out entries that are past their stale window, and a limit that is not a number gives the default page", () => {
		const env = make({ stale: { window: 10 } });
		put(env, { name: "gone.example.net." }, answerOf([a("gone.example.net.", "10.0.10.7", 5)]));
		put(env, { name: "kept.example.net." }, answerOf([a("kept.example.net.", "10.0.10.7", 3600)]));
		env.clock.advance(16_000);
		expect(env.cache.dump().entries.map((entry) => entry.name)).toEqual(["kept.example.net."]);
		for (let i = 0; i < 150; i++) put(env, { name: `n${i}.example.net.` }, answerOf([a(`n${i}.example.net.`, "10.0.10.7", 3600)]));
		expect(env.cache.dump({ limit: Number.NaN }).entries).toHaveLength(100);
	});

	it("5.11 a page holds at most 500 entries", () => {
		const env = make();
		for (let i = 0; i < 520; i++) put(env, { name: `n${i}.example.net.` }, answerOf([a(`n${i}.example.net.`, "10.0.10.7", 3600)]));
		const page = env.cache.dump({ limit: 100000 });
		expect(page.entries).toHaveLength(500);
		expect(env.cache.dump({ after: page.next }).entries).toHaveLength(20);
	});
});

describe("S5 cache: memory and the cost of a hit", () => {
	it("flush lets the entries go", async () => {
		const env = make();
		const held = (() => {
			const { entry } = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 3600)]));
			env.cache.body(entry);
			return new WeakRef(entry);
		})();
		env.cache.flush();
		setFlagsFromString("--expose-gc");
		const collect = runInNewContext("gc");
		await new Promise((resolve) => setImmediate(resolve));
		collect();
		expect(held.deref()).toBeUndefined();
		expect(env.cache.size().entries).toBe(0);
	});

	it("close lets the entries go, and nothing is stored afterwards", async () => {
		const env = make();
		const held = (() => {
			const { entry } = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 3600)]));
			return new WeakRef(entry);
		})();
		env.cache.close();
		setFlagsFromString("--expose-gc");
		const collect = runInNewContext("gc");
		await new Promise((resolve) => setImmediate(resolve));
		collect();
		expect(held.deref()).toBeUndefined();
		const after = put(env, {}, answerOf([a("www.example.net.", "10.0.10.7", 3600)]));
		expect(env.cache.size().entries).toBe(0);
		expect(env.cache.fresh(after.key)).toBeNull();
		expect(env.cache.fail(after.key, after.info, null).failure).not.toBeNull();
		expect(env.cache.size().entries).toBe(0);
	});

	it("a hit touches the Map neither with delete nor with set", () => {
		const env = make();
		const keys = [];
		for (let i = 0; i < 50; i++) keys.push(put(env, { name: `n${i}.example.net.` }, answerOf([a(`n${i}.example.net.`, "10.0.10.7", 3600)])).key);
		const set = vi.spyOn(Map.prototype, "set");
		const del = vi.spyOn(Map.prototype, "delete");
		try {
			for (let round = 0; round < 20; round++) for (const key of keys) env.cache.fresh(key);
			for (const key of keys) env.cache.lookup(key);
			expect(set).not.toHaveBeenCalled();
			expect(del).not.toHaveBeenCalled();
		} finally {
			set.mockRestore();
			del.mockRestore();
		}
	});

	it("a hit on one hot name costs about the same with 0, 10,000 and 40,000 other entries held", () => {
		const env = make({ cache: { size: 256 * MIB } });
		const hot = put(env, { name: "hot.example.net." }, answerOf([a("hot.example.net.", "10.0.10.7", 3600)])).key;
		const cost = () => {
			const samples = [];
			for (let batch = 0; batch < 7; batch++) {
				const start = performance.now();
				for (let i = 0; i < 20000; i++) env.cache.fresh(hot);
				samples.push(((performance.now() - start) * 1000) / 20000);
			}
			return samples.sort((x, y) => x - y)[3];
		};
		cost();
		const none = cost();
		let added = 0;
		const grow = (to) => {
			for (; added < to; added++) {
				const name = `o${added}.example.net.`;
				put(env, { name }, answerOf([a(name, "10.0.10.7", 3600)]));
			}
		};
		grow(10_000);
		const some = cost();
		grow(40_000);
		const many = cost();
		expect(env.cache.size().entries).toBe(40_001);
		// The structural row above is the proof. This only catches a cost that grows with the store: a hit that cost 50 µs
		// at 40,000 entries when S2 used Map delete and set, and a hit here is a few hundredths of a microsecond.
		expect(many).toBeLessThan(10);
		expect(some).toBeLessThan(10);
	});
});

describe("S5 the engine files stay pure", () => {
	for (const file of ["cache.mjs", "miss.mjs"]) {
		it(`${file} imports ${file === "cache.mjs" ? "only the names of S1" : "nothing"}, and reads no clock, timer or random source of its own`, () => {
			const text = readFileSync(new URL(`../../src/lib/engine/${file}`, import.meta.url), "utf8");
			const imports = [...text.matchAll(/^\s*import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
			expect(imports).toEqual(file === "cache.mjs" ? ["./names.mjs"] : []);
			expect(text).not.toMatch(/\brequire\(|\bimport\(/);
			expect(text).not.toMatch(/Date\.now|new Date|performance\.|setTimeout|setInterval|setImmediate|queueMicrotask|Math\.random|process\./);
		});
	}
});
