/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/ttl-max-95.test.vitest.mjs
 *	@Date: 2026-12-23T19:50:31-08:00 (1798084231)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T19:50:31-08:00 (1798084231)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/digby#95: nothing from a stored outside answer goes out with a TTL above `cache.ttl.max`, in a positive
 * answer and in a negative one. A record below it keeps its own TTL, and `cache.ttl.min` never raises a TTL that is sent. What goes
 * out is read from the octets: the entry's body, aged by `join`, decoded. No sleeps: the clock stand-in.
 */

import { describe, expect, it } from "vitest";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { ask, fill, make as makeMiss } from "../helpers/miss-env.mjs";
import { CLASS, TYPE, a, makeQuery, seeded, zeroStats } from "../helpers/reply-fixtures.mjs";

const NAME = "www.example.net.";
const ZONE = "example.net.";
const TYPE_NS = 2;
const TYPE_RRSIG = 46;
const TYPE_DNAME = 39;
const DAY = 86_400;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

const cname = (name, target, ttl) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } });
const ns = (ttl) => ({ name: ZONE, type: TYPE_NS, class: CLASS.IN, ttl, data: { target: "ns1.example.net." } });
const rrsig = (ttl) => ({ name: NAME, type: TYPE_RRSIG, class: CLASS.IN, ttl, data: { typeCovered: 1, algorithm: 13, labels: 3, originalTtl: MONTH, expiration: 1_800_000_000, inception: 1_790_000_000, keyTag: 12345, signerName: ZONE, signature: new Uint8Array(64) } });
const soa = (ttl, minimum) => ({ name: ZONE, type: TYPE.SOA, class: CLASS.IN, ttl, data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: DAY, minimum } });
// a DNAME is opaque rdata to the codec: the wire form of `t.example.org.`
const dname = (ttl) => ({ name: ZONE, type: TYPE_DNAME, class: CLASS.IN, ttl, data: { data: Uint8Array.from([1, 116, 7, 101, 120, 97, 109, 112, 108, 101, 3, 111, 114, 103, 0]) } });
const answerOf = (answers, over = {}) => ({ rcode: 0, answers, authorities: [], authenticated: false, next: null, ...over });
const infoOf = (over = {}) => ({ name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false, ...over });

function make(policy) {
	const stats = zeroStats();
	const clock = createClock();
	const given = readPolicy(policy);
	const reply = createReply({ wire, stats });
	const cache = createCache({ clock, policy: given, reply, format: wire.record.format, stats });
	return { stats, clock, reply, cache };
}

function put(env, answer, over = {}) {
	const info = infoOf(over);
	const key = cacheKey(info);
	return { key, info, entry: env.cache.put(key, info, answer) };
}

/** The reply a client gets for an entry, decoded: its body aged by `join`. */
function sent(env, entry, age = 0) {
	const body = env.cache.body(entry);
	const out = env.reply.join({ query: makeQuery({ name: entry.info.name, type: entry.info.type }), header: { id: 7, opcode: 0, rd: true }, body, tail: null, cookie: null, flags: {}, ttl: { age }, limit: 65535 });
	return wire.decode(out.bytes);
}

const lifetime = (entry) => (entry.expires - entry.stored) / 1000;
const ttls = (records) => records.map((record) => record.ttl);

describe("digby#95 cache.ttl.max limits what is sent", () => {
	it("95.1 a TTL of 30 days, kept for the default 7: it goes out with 7 days, aged from there", () => {
		const env = make();
		const { entry } = put(env, answerOf([a(NAME, "10.0.10.7", MONTH)]));
		expect(lifetime(entry)).toBe(WEEK);
		expect(ttls(sent(env, entry).answers)).toEqual([WEEK]);
		expect(ttls(sent(env, entry, 100).answers)).toEqual([WEEK - 100]);
	});

	it("95.2 cache.ttl.max 60 with two higher TTLs: both go out with 60", () => {
		const env = make({ cache: { ttl: { max: 60 } } });
		const { entry } = put(env, answerOf([a(NAME, "10.0.10.7", 9000), a(NAME, "10.0.10.8", 30_000)]));
		expect(ttls(sent(env, entry, 10).answers)).toEqual([50, 50]);
	});

	it("95.3 every section: the CNAME, the address, the signature and the authority records", () => {
		const env = make();
		const { entry } = put(env, answerOf([cname(NAME, "host.example.net.", MONTH), a("host.example.net.", "10.0.10.7", MONTH), rrsig(MONTH)], { authorities: [ns(2 * MONTH)] }), { dnssec: true });
		const message = sent(env, entry);
		expect(ttls(message.answers)).toEqual([WEEK, WEEK, WEEK]);
		expect(ttls(message.authorities)).toEqual([WEEK]);
		expect(message.answers[2].data.originalTtl).toBe(MONTH);
	});

	it("95.4 an answer cut at a zone of ours is lowered too", () => {
		const env = make();
		const { entry } = put(env, answerOf([cname(NAME, "h.lan.example.com.", MONTH)], { next: "h.lan.example.com." }));
		expect(ttls(entry.answer.answers)).toEqual([WEEK]);
		expect(entry.answer.next).toBe("h.lan.example.com.");
	});
});

describe("digby#95 what stays as the resolver gave it", () => {
	it("95.5 a lifetime from the answer's own lowest TTL: higher ones below cache.ttl.max keep theirs", () => {
		const env = make();
		const returned = answerOf([a(NAME, "10.0.10.7", 300), a(NAME, "10.0.10.8", DAY)], { authorities: [ns(WEEK)] });
		const { entry } = put(env, returned);
		expect(lifetime(entry)).toBe(300);
		expect(entry.answer).toBe(returned);
		expect(ttls(sent(env, entry).answers)).toEqual([300, DAY]);
	});

	it("95.6 a lowest TTL of exactly cache.ttl.max: that record stays, the higher one is lowered", () => {
		const env = make({ cache: { ttl: { max: 60 } } });
		const returned = answerOf([a(NAME, "10.0.10.7", 60), a(NAME, "10.0.10.8", 9000)]);
		const { entry } = put(env, returned);
		expect(ttls(entry.answer.answers)).toEqual([60, 60]);
		expect(entry.answer.answers[0]).toBe(returned.answers[0]);
	});

	it("95.7 the lowest TTL in the authority section counts too", () => {
		const env = make();
		const returned = answerOf([a(NAME, "10.0.10.7", DAY)], { authorities: [ns(300)] });
		const { entry } = put(env, returned);
		expect(lifetime(entry)).toBe(300);
		expect(entry.answer).toBe(returned);
	});

	it("95.8 cache.ttl.min holds the entry longer and raises no TTL that is sent", () => {
		const env = make({ cache: { ttl: { min: 100 } } });
		const returned = answerOf([a(NAME, "10.0.10.7", 30), a(NAME, "10.0.10.8", 9000)]);
		const { entry } = put(env, returned);
		expect(lifetime(entry)).toBe(100);
		expect(entry.answer).toBe(returned);
		expect(ttls(sent(env, entry).answers)).toEqual([30, 9000]);
	});
});

describe("digby#95 the same ways in as digby#79", () => {
	it("95.9 the resolver's own objects are not changed", () => {
		const env = make();
		const returned = answerOf([a(NAME, "10.0.10.7", MONTH)], { authorities: [ns(MONTH)] });
		const before = structuredClone(returned);
		const record = returned.answers[0];
		const { entry } = put(env, returned);
		env.cache.body(entry);
		expect(returned).toEqual(before);
		expect(returned.answers[0]).toBe(record);
		expect(entry.answer).not.toBe(returned);
		expect(entry.answer.answers[0]).not.toBe(record);
	});

	it("95.10 an entry that is not kept is lowered the same way", () => {
		const env = make();
		const entry = env.cache.transient(infoOf(), answerOf([a(NAME, "10.0.10.7", MONTH)]));
		expect(ttls(entry.answer.answers)).toEqual([WEEK]);
	});

	it("95.11 through the misses: the query that waited and a lookup both get the lowered TTL", async () => {
		const env = makeMiss();
		const waited = await fill(env, answerOf([a(NAME, "10.0.10.7", MONTH)]));
		expect(ttls(waited.entry.answer.answers)).toEqual([WEEK]);
		const looked = ask(env, { name: "b.example.net.", isolated: true });
		env.calls.at(-1).done(answerOf([a("b.example.net.", "10.0.10.8", MONTH)]));
		expect(ttls((await looked).entry.answer.answers)).toEqual([WEEK]);
	});
});

describe("digby#95 cache.ttl.max in every stored outside answer", () => {
	it("95.13 a lifetime from the lowest TTL: a record above cache.ttl.max still goes out with cache.ttl.max, not the lifetime", () => {
		const env = make();
		const { entry } = put(env, answerOf([a(NAME, "10.0.10.7", 300), a(NAME, "10.0.10.8", MONTH)], { authorities: [ns(MONTH)] }));
		expect(lifetime(entry)).toBe(300);
		const message = sent(env, entry);
		expect(ttls(message.answers)).toEqual([300, WEEK]);
		expect(ttls(message.authorities)).toEqual([WEEK]);
	});

	it("95.14 a CNAME and its signature in front of an NXDOMAIN: cache.ttl.max, and the SOA the negative lifetime", () => {
		const env = make();
		const { entry } = put(env, answerOf([cname(NAME, "gone.example.net.", MONTH), rrsig(MONTH)], { rcode: 3, authorities: [soa(DAY, 300)] }), { dnssec: true });
		expect(lifetime(entry)).toBe(300);
		const message = sent(env, entry, 100);
		expect(ttls(message.answers)).toEqual([WEEK - 100, WEEK - 100]);
		expect(ttls(message.authorities)).toEqual([200]);
	});

	it("95.15 in a negative answer a CNAME below cache.ttl.max keeps its own TTL, not the negative lifetime's", () => {
		const env = make({ cache: { ttl: { max: 600 } } });
		for (const [given, goes] of [[900, 600], [500, 500]]) {
			const { entry } = put(env, answerOf([cname(NAME, "gone.example.net.", given)], { rcode: 3, authorities: [soa(DAY, 300)] }));
			expect(ttls(entry.answer.answers)).toEqual([goes]);
			expect(ttls(entry.answer.authorities)).toEqual([300]);
		}
		const none = put(env, answerOf([cname(NAME, "gone.example.net.", 500)], { rcode: 3, authorities: [soa(DAY, 0)] }));
		expect(lifetime(none.entry)).toBe(0);
		expect(ttls(none.entry.answer.answers)).toEqual([500]);
	});

	it("95.16 a DNAME in front, in NODATA and in NXDOMAIN", () => {
		const env = make();
		for (const rcode of [0, 3]) {
			const { entry } = put(env, answerOf([dname(MONTH), cname(NAME, "www.example.org.", MONTH)], { rcode, authorities: [soa(DAY, 300)] }));
			expect(ttls(sent(env, entry).answers)).toEqual([WEEK, WEEK]);
			expect(ttls(sent(env, entry).authorities)).toEqual([300]);
		}
	});

	it("95.17 a negative answer cut at a zone of ours", () => {
		const env = make();
		const { entry } = put(env, answerOf([cname(NAME, "h.lan.example.com.", MONTH)], { rcode: 3, next: "h.lan.example.com.", authorities: [soa(DAY, 300)] }));
		expect(ttls(entry.answer.answers)).toEqual([WEEK]);
		expect(ttls(entry.answer.authorities)).toEqual([300]);
		expect(entry.answer.next).toBe("h.lan.example.com.");
	});

	it("95.18 a no without a SOA has no lifetime and is not kept: its records still go out with cache.ttl.max at most", () => {
		const env = make();
		const { entry } = put(env, answerOf([cname(NAME, "gone.example.net.", MONTH)], { rcode: 3, authorities: [ns(MONTH)] }));
		expect(env.cache.size().entries).toBe(0);
		expect(ttls(sent(env, entry).answers)).toEqual([WEEK]);
		expect(ttls(sent(env, entry).authorities)).toEqual([WEEK]);
	});

	it("95.19 cache.negative.max above cache.ttl.max: the no is kept for cache.ttl.max, and its SOA goes out with the time that is left", () => {
		const env = make({ cache: { ttl: { max: 60 } } });
		const { entry, key } = put(env, answerOf([], { rcode: 3, authorities: [soa(DAY, 3600)] }));
		expect(lifetime(entry)).toBe(60);
		expect(ttls(sent(env, entry).authorities)).toEqual([60]);
		env.clock.advance(59_000);
		expect(env.cache.fresh(key)).toBe(entry);
		expect(ttls(sent(env, entry, 59).authorities)).toEqual([1]);
		env.clock.advance(1_000);
		expect(env.cache.fresh(key)).toBeNull();
	});
});

describe("digby#95 a random run against the rule written out", () => {
	const pick = (rand, list) => list[Math.floor(rand() * list.length)];
	const TTLS = [0, 1, 30, 60, 61, 300, 3600, WEEK, WEEK + 1, MONTH];

	/** One drawn case: a positive or a negative answer, the policy, the age, and the lifetime written out by hand. */
	function draw(rand) {
		const max = pick(rand, [60, 300, 3600, WEEK]);
		const min = pick(rand, [0, 30, 60]);
		const negativeMax = pick(rand, [100, 10800, 86400]);
		// half of the draws take only high TTLs, so that cache.ttl.max is often what limits
		const from = rand() < 0.5 ? TTLS : TTLS.filter((ttl) => ttl >= 3600);
		const shape = pick(rand, ["positive", "positive", "nxdomain", "nodata"]);
		const link = rand() < 0.5 ? [cname(NAME, "t.example.net.", pick(rand, from)), rrsig(pick(rand, from))] : [];
		let answers;
		let authorities;
		let life;
		let minimum = null;
		if (shape === "positive") {
			answers = [...link, ...Array.from({ length: 1 + Math.floor(rand() * 3) }, (_, i) => a(NAME, `10.0.10.${i + 1}`, pick(rand, from)))];
			authorities = Array.from({ length: Math.floor(rand() * 3) }, () => ns(pick(rand, from)));
			life = Math.max(min, Math.min(max, ...[...answers, ...authorities].map((record) => record.ttl)));
		} else {
			answers = link;
			// one in five has no SOA: no lifetime, and nothing is kept
			minimum = rand() < 0.2 ? null : pick(rand, from);
			authorities = minimum === null ? [ns(pick(rand, from))] : [soa(pick(rand, from), minimum), ns(pick(rand, from))];
			life = minimum === null ? null : Math.min(authorities[0].ttl, minimum, negativeMax, max, ...link.slice(0, 1).map((record) => record.ttl));
		}
		const age = !life ? 0 : Math.floor(rand() * life);
		const kind = `${shape}|${max}|${min}|${negativeMax}|${minimum}|${[...answers, ...authorities].map((record) => record.ttl).join(",")}`;
		return { answer: answerOf(answers, { authorities, rcode: shape === "nxdomain" ? 3 : 0 }), negative: shape !== "positive", max, min, negativeMax, life, age, kind };
	}

	/** The reply for `entry`: is a TTL not what the rule says, or above cache.ttl.max? */
	function judge(env, entry, given, { negative, max, life, age }) {
		const message = sent(env, entry, age);
		const want = (records, most) => records.map((record) => Math.max(0, Math.min(record.ttl, most) - age));
		const under = negative && life !== null ? life : max;
		const wrong = String(ttls(message.answers)) !== String(want(given.answers, max)) || String(ttls(message.authorities)) !== String(want(given.authorities, under));
		const above = [...message.answers, ...message.authorities].some((record) => record.ttl > max);
		return { wrong, above };
	}

	it("95.12 4,000 draws, positive and negative: nothing goes out above cache.ttl.max, every TTL is the rule's, and 3 faults are found", () => {
		const rand = seeded(95);
		const faults = {
			"nothing lowered": (records) => records,
			"held to the lifetime": (records, one) => records.map((record) => ({ ...record, ttl: Math.min(record.ttl, one.life ?? record.ttl) })),
			"only positive answers held": (records, one) => (one.negative ? records : records.map((record) => ({ ...record, ttl: Math.min(record.ttl, one.max) })))
		};
		const found = Object.fromEntries(Object.keys(faults).map((name) => [name, 0]));
		const cases = new Set();
		let bad = 0;
		let above = 0;
		let limited = 0;
		let negatives = 0;
		for (let i = 0; i < 4000; i++) {
			const one = draw(rand);
			const before = structuredClone(one.answer);
			const env = make({ cache: { ttl: { min: one.min, max: one.max }, negative: { max: one.negativeMax } } });
			const { entry } = put(env, one.answer, { dnssec: true });
			cases.add(`${one.kind}|${one.age}`);
			if (one.negative) negatives++;
			if ([...one.answer.answers, ...one.answer.authorities].some((record) => record.ttl > one.max)) limited++;
			const result = judge(env, entry, one.answer, one);
			if (result.above) above++;
			if (result.wrong || (one.life !== null && lifetime(entry) !== one.life)) bad++;
			expect(one.answer).toEqual(before);
			for (const [name, fault] of Object.entries(faults)) {
				const wrong = { ...entry, answer: { ...entry.answer, answers: fault(one.answer.answers, one), authorities: fault(one.answer.authorities, one) }, body: null };
				if (judge(env, wrong, one.answer, one).wrong) found[name]++;
			}
		}
		console.log(`95.R random: 4000 draws, ${cases.size} different cases, ${negatives} negative, ${limited} with a TTL above ttl.max, ${above} sent above it, ${bad} bad; faults found: ${Object.entries(found).map(([name, count]) => `${name} ${count}`).join(", ")}`);
		expect(above).toBe(0);
		expect(bad).toBe(0);
		expect(cases.size).toBeGreaterThan(2000);
		expect(negatives).toBeGreaterThan(1000);
		expect(limited).toBeGreaterThan(1000);
		for (const count of Object.values(found)) expect(count).toBeGreaterThan(0);
	});
});
