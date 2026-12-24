/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/negative-79.test.vitest.mjs
 *	@Date: 2026-12-23T19:38:26-08:00 (1798083506)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T19:38:26-08:00 (1798083506)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/digby#79: how long a "no" lives at the client. A client keeps it for the smaller of the SOA's TTL and its
 * MINIMUM (RFC 2308 section 5) from the moment it gets it, so no TTL of the authority section may be above the entry's lifetime.
 * What goes out is read from the octets: the entry's body, aged by `join`, decoded. No sleeps: the clock stand-in.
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
const TYPE_NSEC = 47;

const soaOf = (ttl, minimum) => ({ name: ZONE, type: TYPE.SOA, class: CLASS.IN, ttl, data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum } });
const cname = (name, target, ttl) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl, data: { target } });
const ns = (ttl) => ({ name: ZONE, type: TYPE_NS, class: CLASS.IN, ttl, data: { target: "ns1.example.net." } });
const nsec = (ttl) => ({ name: NAME, type: TYPE_NSEC, class: CLASS.IN, ttl, data: { next: "x.example.net.", types: [1, TYPE_RRSIG, TYPE_NSEC] } });
const rrsig = (name, typeCovered, ttl) => ({ name, type: TYPE_RRSIG, class: CLASS.IN, ttl, data: { typeCovered, algorithm: 13, labels: 2, originalTtl: 86400, expiration: 1_800_000_000, inception: 1_790_000_000, keyTag: 12345, signerName: ZONE, signature: new Uint8Array(64) } });

const answerOf = (authorities, over = {}) => ({ rcode: 0, answers: [], authorities, authenticated: false, next: null, ...over });
const nxdomain = (soaTtl = 86400, minimum = 300, over = {}) => answerOf([soaOf(soaTtl, minimum)], { rcode: 3, ...over });
const nodata = (soaTtl = 86400, minimum = 300, over = {}) => answerOf([soaOf(soaTtl, minimum)], over);

const infoOf = (over = {}) => ({ name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: true, route: null, dnssec: false, unchecked: false, ...over });

function make(policy) {
	const stats = zeroStats();
	const clock = createClock();
	const given = readPolicy(policy);
	const reply = createReply({ wire, stats });
	const cache = createCache({ clock, policy: given, reply, format: wire.record.format, stats });
	return { stats, clock, reply, cache };
}

/** Store an answer and give back its entry and key. */
function put(env, answer, over = {}) {
	const info = infoOf(over);
	const key = cacheKey(info);
	return { key, info, entry: env.cache.put(key, info, answer) };
}

/** The reply a client gets for an entry, decoded: its body with `ttl` applied by `join`. */
function sent(env, entry, ttl = { age: 0 }) {
	const body = env.cache.body(entry);
	const out = env.reply.join({ query: makeQuery({ name: entry.info.name, type: entry.info.type }), header: { id: 7, opcode: 0, rd: true }, body, tail: null, cookie: null, flags: {}, ttl, limit: 65535 });
	return wire.decode(out.bytes);
}

/** Seconds a client keeps a "no" it got: the smaller of the SOA's TTL and its MINIMUM (RFC 2308 section 5). */
function keptBy(message) {
	const soa = message.authorities.find((record) => record.type === TYPE.SOA);
	return Math.min(soa.ttl, soa.data.minimum);
}

const lifetime = (entry) => (entry.expires - entry.stored) / 1000;
const ttls = (records) => records.map((record) => record.ttl);

describe("digby#79 a no never outlives its entry at the client", () => {
	for (const [what, answer] of [["NXDOMAIN", nxdomain], ["NODATA", nodata]]) {
		it(`79.1 ${what}, SOA TTL 86,400 and MINIMUM 300: at age 0, 100 and 299 the SOA's TTL is what the entry has left`, () => {
			const env = make();
			const { entry } = put(env, answer());
			expect(lifetime(entry)).toBe(300);
			for (const age of [0, 100, 299]) {
				const message = sent(env, entry, { age });
				expect(message.authorities[0].ttl).toBe(300 - age);
				expect(message.authorities[0].data.minimum).toBe(300);
				expect(age + keptBy(message)).toBeLessThanOrEqual(300);
			}
		});
	}

	it("79.2 cache.negative.max 100 below the MINIMUM: the SOA goes out with what the entry has left of 100", () => {
		const env = make({ cache: { negative: { max: 100 } } });
		const { entry } = put(env, nxdomain());
		expect(lifetime(entry)).toBe(100);
		for (const age of [0, 40, 99]) {
			const message = sent(env, entry, { age });
			expect(message.authorities[0].ttl).toBe(100 - age);
			expect(age + keptBy(message)).toBeLessThanOrEqual(100);
		}
	});

	it("79.3 a MINIMUM above the SOA's TTL: nothing to lower, the entry holds the resolver's own answer", () => {
		const env = make();
		const returned = nxdomain(60, 3600);
		const { entry } = put(env, returned);
		expect(entry.answer).toBe(returned);
		expect(sent(env, entry, { age: 10 }).authorities[0].ttl).toBe(50);
	});

	it("79.4 NODATA behind a CNAME with the smallest TTL: the SOA is lowered to the CNAME's 60, the CNAME keeps its own", () => {
		const env = make();
		const { entry } = put(env, nodata(86400, 300, { answers: [cname(NAME, "plain.example.net.", 60)] }));
		expect(lifetime(entry)).toBe(60);
		const message = sent(env, entry, { age: 20 });
		expect(ttls(message.answers)).toEqual([40]);
		expect(ttls(message.authorities)).toEqual([40]);
	});

	it("79.5 NXDOMAIN behind a CNAME with a large TTL: the CNAME keeps its 900, the SOA goes to 300", () => {
		const env = make();
		const { entry } = put(env, nxdomain(86400, 300, { answers: [cname(NAME, "gone.example.net.", 900)] }));
		const message = sent(env, entry, { age: 100 });
		expect(ttls(message.answers)).toEqual([800]);
		expect(ttls(message.authorities)).toEqual([200]);
	});

	it("79.6 with DO: the signatures and NSEC records of the authority section are lowered too, a lower TTL stays", () => {
		const env = make();
		const { entry } = put(env, answerOf([soaOf(86400, 300), rrsig(ZONE, TYPE.SOA, 86400), nsec(86400), rrsig(NAME, TYPE_NSEC, 30)], { rcode: 3 }), { dnssec: true });
		expect(ttls(entry.answer.authorities)).toEqual([300, 300, 300, 30]);
		const message = sent(env, entry, { age: 10 });
		expect(ttls(message.authorities)).toEqual([290, 290, 290, 20]);
		expect(message.authorities[1].data.originalTtl).toBe(86400);
	});

	it("79.7 the resolver's own objects are not changed", () => {
		const env = make();
		const returned = answerOf([soaOf(86400, 300), rrsig(ZONE, TYPE.SOA, 86400)], { rcode: 3 });
		const before = structuredClone(returned);
		const records = [...returned.authorities];
		const { entry } = put(env, returned);
		env.cache.body(entry);
		expect(returned).toEqual(before);
		expect(returned.authorities).toEqual(before.authorities);
		expect(returned.authorities[0]).toBe(records[0]);
		expect(entry.answer).not.toBe(returned);
		expect(entry.answer.authorities[0]).not.toBe(records[0]);
	});

	it("79.8 an entry that is not kept (a lookup, a call that lost its place) is lowered the same way", () => {
		const env = make();
		const returned = nxdomain();
		const entry = env.cache.transient(infoOf(), returned);
		expect(ttls(entry.answer.authorities)).toEqual([300]);
		expect(ttls(sent(env, entry, { age: 100 }).authorities)).toEqual([200]);
		expect(returned.authorities[0].ttl).toBe(86400);
	});

	it("79.9 a lifetime of 0, by cache.negative.max or by the MINIMUM: nothing is kept and the SOA goes out with 0", () => {
		for (const [policy, answer] of [[{ cache: { negative: { max: 0 } } }, nxdomain()], [undefined, nxdomain(86400, 0)]]) {
			const env = make(policy);
			const { entry } = put(env, answer);
			expect(env.cache.size().entries).toBe(0);
			expect(ttls(sent(env, entry).authorities)).toEqual([0]);
		}
	});

	it("79.10 stale: the entry holds the lowered TTL, and a stale reply still has its own 30", () => {
		const env = make();
		const { key } = put(env, nxdomain());
		env.clock.advance(300_000);
		const found = env.cache.lookup(key);
		expect(found.state).toBe("stale");
		expect(ttls(found.entry.answer.authorities)).toEqual([300]);
		expect(ttls(sent(env, found.entry, { fixed: 30 }).authorities)).toEqual([30]);
	});

	it("79.11 a positive answer with authority records is left as it is", () => {
		const env = make();
		const returned = answerOf([ns(86400)], { answers: [a(NAME, "10.0.10.7", 300)] });
		const { entry } = put(env, returned);
		expect(entry.answer).toBe(returned);
		expect(ttls(sent(env, entry, { age: 100 }).authorities)).toEqual([86300]);
	});

	it("79.12 an answer cut at a zone of ours is not a no and is left as it is", () => {
		const env = make();
		const returned = answerOf([soaOf(86400, 300)], { answers: [cname(NAME, "h.lan.example.com.", 60)], next: "h.lan.example.com." });
		const { entry } = put(env, returned);
		expect(entry.answer).toBe(returned);
	});

	it("79.13 a no without a SOA has no lifetime: it stays as it is", () => {
		const env = make();
		const returned = answerOf([ns(86400)], { rcode: 3 });
		const { entry } = put(env, returned);
		expect(entry.answer).toBe(returned);
		expect(env.cache.size().entries).toBe(0);
	});

	it("79.14 through the misses, the first reply included: the query that waited and a lookup both get the lowered SOA", async () => {
		const env = makeMiss();
		const waited = await fill(env, nxdomain());
		expect(waited.status).toBe("ok");
		expect(ttls(waited.entry.answer.authorities)).toEqual([300]);
		const looked = ask(env, { name: "b.example.net.", isolated: true });
		env.calls.at(-1).done(nxdomain());
		expect(ttls((await looked).entry.answer.authorities)).toEqual([300]);
	});
});

describe("digby#79 a random run against a client that keeps the answer by RFC 2308", () => {
	const pick = (rand, list) => list[Math.floor(rand() * list.length)];

	/** One drawn case: the answer, the policy's negative.max, the age it is asked at, and the lifetime written out by hand. */
	function draw(rand) {
		const soaTtl = pick(rand, [0, 1, 30, 300, 3600, 86400]);
		const minimum = pick(rand, [0, 1, 60, 300, 900, 86400]);
		const max = pick(rand, [0, 100, 10800, 86400]);
		const link = pick(rand, [null, null, 0, 45, 600, 86400]);
		const extra = pick(rand, [null, 20, 86400]);
		const rcode = pick(rand, [0, 3]);
		const authorities = [soaOf(soaTtl, minimum)];
		if (extra !== null) authorities.push(rrsig(ZONE, TYPE.SOA, extra), nsec(extra));
		const answers = link === null ? [] : [cname(NAME, "t.example.net.", link)];
		const bounds = [soaTtl, minimum, max, ...(link === null ? [] : [link])];
		const life = Math.min(...bounds);
		const age = life === 0 ? 0 : Math.floor(rand() * life);
		const kind = `${rcode}|${soaTtl}|${minimum}|${max}|${link}|${extra}`;
		return { answer: answerOf(authorities, { rcode, answers }), max, life, age, kind };
	}

	/** Does the reply for `entry` break a rule? `given` is the resolver's answer. */
	function broken(env, entry, given, { life, age }) {
		const message = sent(env, entry, { age });
		if (age + keptBy(message) > life) return true;
		const wantAuthorities = given.authorities.map((record) => Math.max(0, Math.min(record.ttl, life) - age));
		const wantAnswers = given.answers.map((record) => Math.max(0, record.ttl - age));
		return String(ttls(message.authorities)) !== String(wantAuthorities) || String(ttls(message.answers)) !== String(wantAnswers);
	}

	it("79.15 3,000 draws: no client keeps a no past the entry's end, and 3 faults are found", () => {
		const rand = seeded(79);
		const faults = {
			"nothing lowered": (given) => given.authorities,
			"only the SOA lowered": (given, kept) => given.authorities.map((record, i) => (record.type === TYPE.SOA ? kept.authorities[i] : record)),
			"lowered to the MINIMUM": (given) => given.authorities.map((record) => ({ ...record, ttl: Math.min(record.ttl, given.authorities[0].data.minimum) }))
		};
		const found = Object.fromEntries(Object.keys(faults).map((name) => [name, 0]));
		const cases = new Set();
		let bad = 0;
		for (let i = 0; i < 3000; i++) {
			const one = draw(rand);
			const before = structuredClone(one.answer);
			const env = make({ cache: { negative: { max: one.max } } });
			const { entry } = put(env, one.answer, { dnssec: true });
			cases.add(`${one.kind}|${one.age}`);
			if (lifetime(entry) !== one.life || broken(env, entry, one.answer, one)) bad++;
			expect(one.answer).toEqual(before);
			for (const [name, fault] of Object.entries(faults)) {
				const wrong = { ...entry, answer: { ...entry.answer, authorities: fault(one.answer, entry.answer) }, body: null };
				if (broken(env, wrong, one.answer, one)) found[name]++;
			}
		}
		console.log(`79.R random: 3000 draws, ${cases.size} different cases, ${bad} bad; faults found: ${Object.entries(found).map(([name, count]) => `${name} ${count}`).join(", ")}`);
		expect(bad).toBe(0);
		expect(cases.size).toBeGreaterThan(1500);
		for (const count of Object.values(found)) expect(count).toBeGreaterThan(0);
	});
});
