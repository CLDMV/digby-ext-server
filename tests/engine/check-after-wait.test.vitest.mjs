/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/check-after-wait.test.vitest.mjs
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
 * @fileoverview What `cache.check` says after a wait, a call that asked too much, and cases no other row holds
 * (CLDMV/digby#13, slice S5).
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, a, addressOf, ask, cacheKey, fill, good, make, readPolicy } from "../helpers/miss-env.mjs";

const HOST = "ns1.lan.example.com.";
const inside = () => ({ addresses: ["10.0.10.53"] });
const hidden = () => ({ addresses: [] });
const outside = { lan: false, from: "203.0.113.9" };
/** The resolver asks for `count` different name servers. */
const askFor = (call, count) => {
	for (let i = 0; i < count; i++) call.options.address(`ns${i}.lan.example.com.`, null);
};
/** What a query keeps of a part of its chain: never the entry itself (clause 10). */
const partOf = (entry) => ({ asked: entry.asked, checked: entry.checked });

describe("check after a wait", () => {
	it("check: false when our zones say something else, true when they say the same, and true without asking when nothing was asked", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside });
		env.calls[0].options.address(HOST, null);
		env.calls[0].done(good());
		const { entry } = await pending;
		expect(env.cache.check(entry, { zones: {}, address: hidden })).toBe(false);
		expect(env.cache.check(partOf(entry), { zones: {}, address: hidden })).toBe(false);
		expect(env.cache.check(entry, { zones: {}, address: inside })).toBe(true);
		const plain = await fill(env, good("10.0.10.8", 60, "b.example.net."), { ...outside, name: "b.example.net." });
		let asked = 0;
		expect(env.cache.check(plain.entry, { zones: {}, address: () => (asked++, null) })).toBe(true);
		expect(asked).toBe(0);
	});
	it("check: a query with newer zones that joined the call can tell that its answer doesn't hold", async () => {
		const env = make();
		const first = ask(env, { ...outside, address: inside });
		const zones = {};
		const joined = ask(env, { ...outside, from: "203.0.113.10", address: hidden, zones });
		expect(env.calls).toHaveLength(1);
		env.calls[0].options.address(HOST, null);
		env.calls[0].done(good());
		expect(env.cache.check((await joined).entry, { zones, address: hidden })).toBe(false);
		expect(env.cache.check((await first).entry, { zones: env.zones, address: inside })).toBe(true);
	});
});

describe("a call that asked too much", () => {
	it("overflow: its answer doesn't hold for other zones", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside });
		askFor(env.calls[0], 65);
		env.calls[0].done(good());
		const { entry } = await pending;
		expect(env.cache.check(entry, { zones: env.zones, address: inside })).toBe(true);
		expect(env.cache.check(entry, { zones: {}, address: hidden })).toBe(false);
	});
	it("overflow: nor when only the 65th name server changed", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside });
		askFor(env.calls[0], 65);
		env.calls[0].done(good());
		const { entry } = await pending;
		const last = (host) => (host === "ns64.lan.example.com." ? hidden() : inside());
		expect(env.cache.check(entry, { zones: {}, address: last })).toBe(false);
	});
	it("overflow: nor what a query keeps of the entry", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside });
		askFor(env.calls[0], 65);
		env.calls[0].done(good());
		expect(env.cache.check(partOf((await pending).entry), { zones: {}, address: hidden })).toBe(false);
	});
	it("overflow: the same for a lookup's own call", async () => {
		const env = make();
		const pending = ask(env, { ...outside, address: inside, isolated: true });
		askFor(env.calls[0], 65);
		env.calls[0].done(good());
		expect(env.cache.check((await pending).entry, { zones: {}, address: hidden })).toBe(false);
	});
});

describe("cases no other row holds", () => {
	it("a call that lost its place fails while the newer one has stored a failure: its query gets the reason of its own call", async () => {
		const env = make();
		const first = ask(env, outside);
		const second = ask(env, { ...outside, from: "203.0.113.10", strict: 1, zones: {} });
		env.calls[1].fail("timeout");
		expect(await second).toMatchObject({ status: "failed", error: { code: 22 } });
		env.calls[0].fail("unreachable");
		expect(await first).toMatchObject({ status: "failed", error: { code: 23 }, code: "unreachable" });
	});
	it("the list counts: 200 + 16, an object of 40 + 3 x 16, a host of 80 and an address of 60 = 444", () => {
		const size = (asked) => {
			const env = make();
			const info = { name: NAME, type: TYPE.A, class: CLASS.IN, view: "lan", lan: false, route: null, dnssec: false, unchecked: false };
			env.cache.put(cacheKey(info), info, good(), { asked, zones: env.zones });
			return env.cache.size().size;
		};
		expect(size([{ host: HOST, from: null, said: "10.0.10.53" }]) - size(null)).toBe(444);
	});
	it("5.28 many types: 130,000 in one NSEC are kept, 131,100 are a fault and a failure", async () => {
		const env = make();
		const nsec = (count) => ({ ...good(), answers: [{ name: NAME, type: 47, class: CLASS.IN, ttl: 60, data: { next: "z.example.net.", types: Array.from({ length: count }, (_, i) => i) } }] });
		expect((await fill(env, nsec(130_000), { ...outside, type: 47 })).status).toBe("ok");
		expect(env.cache.size().entries).toBe(1);
		expect((await fill(env, nsec(131_100), { ...outside, type: 47, lan: true })).status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});
	it("5.28 long names: 880 records with a name of 1,000 characters are kept, 940 are a fault and a failure", async () => {
		const env = make();
		const long = "x".repeat(999) + ".";
		const many = (count) => ({ ...good(), answers: Array.from({ length: count }, () => a(long, "10.0.10.7", 60)) });
		expect((await fill(env, many(880), { ...outside, name: long })).status).toBe("ok");
		expect((await fill(env, many(940), { ...outside, lan: true, name: long })).status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});
	it("5.35 a longer window while a query waits: the copy is sent at the failure", async () => {
		const env = make();
		await fill(env, good(), outside);
		env.clock.advance(100_000);
		const set = (window) => {
			const next = readPolicy({ stale: { window } });
			env.cache.configure(next);
			env.miss.configure(next);
		};
		set(10);
		const pending = ask(env, outside);
		expect(env.calls).toHaveLength(2);
		set(3_600);
		env.calls[1].fail("timeout");
		const result = await pending;
		expect(result.status).toBe("stale");
		expect(addressOf(result)).toBe("10.0.10.7");
	});
	it("5.36 TTL 0: an answer the codec can't encode is one fault, however often the body is wanted", async () => {
		const env = make();
		const answer = { ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 0, data: { strings: [] } }] };
		const { entry } = await fill(env, answer, { ...outside, type: TYPE.TXT });
		for (let i = 0; i < 3; i++) expect(env.cache.body(entry).rcode).toBe(2);
		expect(env.stats.fault).toBe(1);
	});
});
