/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/review-findings.test.vitest.mjs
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
 * @fileoverview The behaviour each finding of the S5 review asks for (H2, H3, M1 to M4, L1 to L3), with the rules of clauses 1, 5, 7 and 8.
 */

import { describe, expect, it } from "vitest";
import { CLASS, NAME, TYPE, addressOf, ask, fill, good, make, readPolicy, settled } from "../helpers/miss-env.mjs";

describe("review findings", () => {
	// H2: www.example.net. is public, its name server ns1.lan.example.com. is ours. `inside` is address() before the save, `hidden` after it.
	const inside = () => ({ addresses: ["10.0.10.53"] });
	const hidden = () => ({ addresses: [] });
	const outside = { lan: false, from: "203.0.113.9" };
	// the zones index of a query that runs after the save is a new object
	const later = (env) => (env.later ??= {});
	/** What the resolver does first: it asks about the name server. */
	const look = (call) => call.options.address("ns1.lan.example.com.", null);

	it("H2 stored: an answer learnt from a server that address() gave isn't used once strict went up", async () => {
		const env = make();
		const before = ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await before;
		ask(env, { ...outside, address: hidden, zones: later(env) });
		expect(env.calls).toHaveLength(2);
	});
	it("H2 stale: nor as a stale copy", async () => {
		const env = make();
		const before = ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await before;
		env.clock.advance(61_000);
		const after = ask(env, { ...outside, address: hidden, zones: later(env), strict: 1 });
		env.calls[1].fail("timeout");
		expect((await after).status).toBe("failed");
	});
	it("H2 running: a query from after the change doesn't join the call from before it", async () => {
		const env = make();
		ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		ask(env, { ...outside, address: hidden, zones: later(env), strict: 1 });
		expect(env.calls).toHaveLength(2);
	});
	it("H2 running: with the same strict a query joins the call", async () => {
		const env = make();
		ask(env, { ...outside, address: inside });
		ask(env, { ...outside, address: inside, from: "203.0.113.10" });
		expect(env.calls).toHaveLength(1);
		env.miss.close();
	});
	it("H2 restart: a query that starts again after its wait isn't given the old call's answer from the cache", async () => {
		const env = make();
		const waited = ask(env, { ...outside, address: inside });
		look(env.calls[0]);
		env.calls[0].done(good("10.0.10.60"));
		await waited;
		const again = ask(env, { ...outside, address: hidden, zones: later(env), strict: 1 });
		expect(env.calls).toHaveLength(2);
		env.calls[1].fail("unreachable");
		expect((await again).status).toBe("failed");
	});

	it("H3 the weight of a record follows what it holds: 60,000 empty TXT strings are over the limit of one entry", async () => {
		const env = make();
		const strings = Array.from({ length: 60_000 }, () => new Uint8Array(0));
		const answer = { ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 60, data: { strings } }] };
		const pending = ask(env, { ...outside, type: TYPE.TXT });
		env.calls[0].done(answer);
		expect((await pending).status).toBe("failed");
		expect(env.stats.fault).toBe(1);
	});

	const unencodable = () => ({ ...good(), answers: [{ name: NAME, type: TYPE.TXT, class: CLASS.IN, ttl: 86400, data: { strings: [] } }] });
	it("M1 fresh: an answer the codec can't encode gives a SERVFAIL body, not a throw for each query until its TTL ends", async () => {
		const env = make();
		const { entry } = await fill(env, unencodable(), { type: TYPE.TXT });
		let body = null;
		expect(() => (body = env.cache.body(entry))).not.toThrow();
		expect(body.rcode).toBe(2);
		expect(env.stats.fault).toBe(1);
	});
	it("M1 fresh: and it is asked for again after cache.failure", async () => {
		const env = make();
		const { entry } = await fill(env, unencodable(), { type: TYPE.TXT });
		env.cache.body(entry);
		env.clock.advance(5_000);
		ask(env, { type: TYPE.TXT });
		expect(env.calls).toHaveLength(2);
	});

	it("M2 entry: a flushed copy isn't sent as stale to a query that was waiting (miss.flush, then cache.flush)", async () => {
		const env = make();
		await fill(env);
		env.clock.advance(61_000);
		const waiting = ask(env);
		env.miss.flush({ name: NAME });
		expect(env.cache.flush({ name: NAME })).toEqual({ removed: 1 });
		env.clock.advance(1_800);
		const result = await Promise.race([waiting, Promise.resolve({ status: "waiting" })]);
		expect(result.status).not.toBe("stale");
	});
	it("M2 call: an answer that was asked for before a flush isn't in the cache after it", async () => {
		const env = make();
		const before = ask(env);
		env.miss.flush();
		env.cache.flush();
		env.calls[0].done(good("10.0.10.1"));
		await before;
		await settled();
		expect(env.cache.size().entries).toBe(0);
	});

	it("M3 stale.enabled turned off applies to the copies that are there", async () => {
		const env = make();
		await fill(env);
		const off = readPolicy({ stale: { enabled: false } });
		env.cache.configure(off);
		env.miss.configure(off);
		env.clock.advance(61_000);
		const pending = ask(env);
		env.calls[1].fail("timeout");
		expect((await pending).status).toBe("failed");
	});
	it("M3 a shorter stale.window applies to the copies that are there", async () => {
		const env = make();
		await fill(env);
		const short = readPolicy({ stale: { window: 10 } });
		env.cache.configure(short);
		env.miss.configure(short);
		env.clock.advance(600_000);
		const pending = ask(env);
		env.calls[1].fail("timeout");
		expect((await pending).status).toBe("failed");
	});

	it("M4 open calls have a limit: stale.wait 0 and 3,000 expired names from one client", async () => {
		const env = make({ stale: { wait: 0 } });
		for (let i = 0; i < 3000; i++) await fill(env, good("10.0.10.7", 60, `n${i}.example.net.`), { name: `n${i}.example.net.` });
		env.clock.advance(61_000);
		for (let i = 0; i < 3000; i++) {
			ask(env, { name: `n${i}.example.net.` });
			env.clock.advance(0);
		}
		expect(env.miss.size().open).toBeLessThanOrEqual(env.policy.pending.total);
	});

	it("L1 a query that arrived 1 ms before its fetch still gets extended error 22 when nobody answers", async () => {
		const env = make();
		const pending = ask(env, { deadline: env.clock.now() + 3_999 });
		env.clock.advance(4_000);
		expect(await pending).toMatchObject({ status: "failed", error: { code: 22 } });
	});
	it("L2 a lookup's failed call isn't answered with the old copy when the cache has a new one by then", async () => {
		const env = make();
		await fill(env, good("10.0.10.1"));
		env.clock.advance(61_000);
		const lookup = ask(env, { isolated: true });
		const client = ask(env);
		env.calls[2].done(good("10.0.10.2"));
		await client;
		env.calls[1].fail("timeout");
		expect(addressOf(await lookup)).not.toBe("10.0.10.1");
	});
	it("L3 flush below doesn't take a name whose first label holds an escaped dot", async () => {
		const env = make();
		await fill(env, good("10.0.10.7", 60, "a\\.example.net."), { name: "a\\.example.net." });
		expect(env.cache.flush({ name: "example.net.", below: true })).toEqual({ removed: 0 });
	});
});
