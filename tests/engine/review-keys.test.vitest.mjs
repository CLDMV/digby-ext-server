/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/review-keys.test.vitest.mjs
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
 * @fileoverview What separates two questions in the cache and misses, the body and the lifetime: rules the S5 review found right and no other row holds (row 5.40).
 */

import { describe, expect, it } from "vitest";
import { NAME, TYPE, a, addressOf, ask, cacheKey, fill, good, make, soa } from "../helpers/miss-env.mjs";

describe("review: what separates two questions", () => {
	const base = { view: "lan", lan: true, route: null, dnssec: { wanted: false, unchecked: false }, type: TYPE.A, name: NAME };
	const others = {
		view: { view: "guest" },
		lan: { lan: false },
		route: { route: { kind: "stub", id: "example.net.#1", zone: "example.net.", to: [] } },
		"the DO bit": { dnssec: { wanted: true, unchecked: false } },
		"the CD bit": { dnssec: { wanted: false, unchecked: true } },
		type: { type: TYPE.ANY },
		name: { name: "other.example.net." }
	};
	for (const [what, over] of Object.entries(others)) {
		it(`${what}: its own call while the first runs, its own entry, its own answer from the cache`, async () => {
			const env = make();
			const one = ask(env, base);
			const two = ask(env, { ...base, ...over });
			expect(env.calls).toHaveLength(2);
			env.calls[0].done(good("10.0.10.1"));
			env.calls[1].done(good("10.0.10.2", 60, over.name ?? NAME));
			expect([addressOf(await one), addressOf(await two)]).toEqual(["10.0.10.1", "10.0.10.2"]);
			expect([addressOf(await ask(env, base)), addressOf(await ask(env, { ...base, ...over }))]).toEqual(["10.0.10.1", "10.0.10.2"]);
			expect(env.calls).toHaveLength(2);
			expect(env.cache.size().entries).toBe(2);
		});
	}
	it("the key as section 8.1 writes it", () => {
		expect(cacheKey({ view: "lan", lan: false, route: "r#1", dnssec: true, unchecked: false, type: 28, name: NAME })).toBe(`lan|0|r#1|1|0|28|${NAME}`);
	});
});

describe("review: the body and the lifetime", () => {
	it("AD is the resolver's authenticated, and only a real true", async () => {
		const env = make();
		const yes = await fill(env, { ...good(), authenticated: true });
		expect(env.cache.body(yes.entry).ad).toBe(true);
		const no = await fill(env, { ...good("10.0.10.7", 60, "b.example.net."), authenticated: "yes" }, { name: "b.example.net." });
		expect(env.cache.body(no.entry).ad).toBe(false);
	});
	it("a lower TTL in the authority section counts for data too", async () => {
		const env = make();
		const { entry } = await fill(env, { ...good("10.0.10.7", 300), authorities: [soa(20, 300)] });
		expect(entry.expires - entry.stored).toBe(20_000);
	});
	it("a TTL-0 answer goes to every query that waited, and the next query asks again", async () => {
		const env = make();
		const all = [ask(env), ask(env, { from: "10.0.10.51" })];
		env.calls[0].done(good("10.0.10.7", 0));
		expect((await Promise.all(all)).map(addressOf)).toEqual(["10.0.10.7", "10.0.10.7"]);
		ask(env);
		expect(env.calls).toHaveLength(2);
		env.miss.close();
	});
	it("the starter stops waiting: the one that joined still gets the answer", async () => {
		const env = make();
		const first = ask(env, { deadline: env.clock.now() + 100 });
		const second = ask(env, { from: "10.0.10.51" });
		env.clock.advance(100);
		expect((await first).status).toBe("failed");
		expect(env.calls[0].options.signal.aborted).toBe(false);
		env.calls[0].done(good());
		expect(addressOf(await second)).toBe("10.0.10.7");
	});
	it("a name inside the answer is no flush match for a name that isn't under it", async () => {
		const env = make();
		await fill(env, { ...good(), answers: [a(NAME, "10.0.10.7", 60)] });
		expect(env.cache.flush({ name: "ww.example.net.", below: true })).toEqual({ removed: 0 });
	});
});
