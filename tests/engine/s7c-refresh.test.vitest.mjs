/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7c-refresh.test.vitest.mjs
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
 * @fileoverview A hit that is sent from the stored octets counts for early refresh and sets it off as one that is put together
 * does (CLDMV/digby#13, slice S7c; CLDMV/digby#112, row Z11).
 */

import { describe, expect, it, vi } from "vitest";

import { bytesOf, edns, env, follow, lan } from "../helpers/s7b-env.mjs";
import { part, recA, routed } from "../helpers/s3-zones.mjs";
import { make, NAME } from "../helpers/x6-env.mjs";

const seen = vi.hoisted(() => ({ bodies: 0, refresh: false, hit: false }));

vi.mock("../../src/lib/engine/miss.mjs", async (original) => {
	const real = await original();
	return {
		...real,
		createMiss(options) {
			const misses = real.createMiss(options);
			return {
				...misses,
				refresh(args) {
					if (seen.refresh) throw new Error("boom");
					return misses.refresh(args);
				}
			};
		}
	};
});

vi.mock("../../src/lib/engine/cache.mjs", async (original) => {
	const { counting } = await import("../helpers/s7c-env.mjs");
	const counted = counting(await original(), seen);
	return {
		...counted,
		createCache(options) {
			const cache = counted.createCache(options);
			return {
				...cache,
				hit(...args) {
					if (seen.hit) throw new Error("boom");
					return cache.hit(...args);
				}
			};
		}
	};
});

/** An engine with a filled cache, and the count of bodies from here on. */
async function filled(more = {}) {
	const api = await make(more);
	await api.fill();
	const from = seen.bodies;
	api.bodies = () => seen.bodies - from;
	return api;
}
/** Ask at each of these seconds. */
function hits(api, ...at) {
	for (const seconds of at) {
		api.to(seconds);
		api.hit();
	}
}

describe("Z11 a hit from the stored octets", () => {
	it("the third, with little life left, sets off one refresh after its reply; the next question has the new address", async () => {
		const api = await filled();
		hits(api, 10, 20, 95);
		expect([api.bodies(), api.calls.length, api.calls[1]?.begun]).toEqual([3, 2, 4]);
		expect(api.prefetch()).toEqual({ started: 1, failed: 0, skipped: 0 });
		await api.release();
		expect([api.hit(), api.bodies()]).toEqual(["10.0.20.2", 4]);
	});

	it("two hits set off nothing", async () => {
		const api = await filled();
		hits(api, 10, 95);
		expect([api.bodies(), api.calls.length]).toEqual([2, 1]);
	});

	it("a question that waited and was put together again counts its hit once", async () => {
		const [first, target] = ["www.example.net.", "host.corp.example.com."];
		const answers = (question, options) => (question.name === first ? follow(options, first, target, "203.0.113.7", 100) : part({ answers: [recA(target, "203.0.113.9", 1)] }));
		const api = await make({ zones: [routed("corp.example.com.")], answers });
		await api.fill(first);
		api.to(20);
		await api.fill(first);
		api.to(95);
		await api.fill(first);
		expect(api.prefetch().started).toBe(0);
		api.to(96);
		await api.fill(first);
		expect(api.prefetch().started).toBe(1);
	});

	it("without RD it is sent from the stored octets, and counts and asks nothing", async () => {
		const api = await filled();
		for (const at of [10, 20, 95]) {
			api.to(at);
			expect(api.hit(NAME, lan(), { rd: false })).toBe("10.0.20.1");
		}
		expect([api.bodies(), api.calls.length]).toEqual([3, 1]);
		hits(api, 96, 97);
		expect(api.calls.length).toBe(1);
		hits(api, 98);
		expect(api.calls.length).toBe(2);
	});

	it("a reply the limiter drops sets off nothing", async () => {
		const api = await filled({ policy: { rrl: { rate: 1, window: 1, slip: 0 } } });
		hits(api, 10, 20);
		api.to(95);
		expect(api.hit(NAME, lan(), { rd: false })).toBe("10.0.20.1");
		expect(api.hit()).toBe(null);
		expect([api.counters().dropped.limited, api.calls.length]).toEqual([1, 1]);
	});

	it("a send that throws sets off the refresh, as for a reply put together", async () => {
		const api = await filled();
		hits(api, 10, 20);
		api.to(95);
		const receive = api.engine.open({
			listener: "lan",
			transport: "udp",
			send: () => {
				throw new Error("boom");
			}
		});
		await receive(bytesOf({ name: NAME, edns: edns() }), lan(), { address: "10.0.10.11", port: 53 });
		expect([api.bodies(), api.calls.length, api.prefetch().started, api.counters().fault]).toEqual([3, 2, 1, 1]);
	});

	it("a throw from refresh for the first name of a chain leaves the second name's to be tried", async () => {
		seen.refresh = seen.hit = false;
		const [first, target] = ["www.example.net.", "host.corp.example.com."];
		const answers = (question, options) => (question.name === first ? follow(options, first, target, "203.0.113.7", 100) : part({ answers: [recA(target, "203.0.113.9", 100)] }));
		const api = await make({ zones: [routed("corp.example.com.")], answers });
		await api.fill(first);
		for (const at of [10, 20]) {
			api.to(at);
			api.hit(first);
		}
		api.to(95);
		seen.refresh = true;
		expect(api.hit(first)).not.toBe(null);
		seen.refresh = false;
		expect(api.counters().fault).toBe(2);
	});

	for (const where of ["refresh", "hit"]) {
		it(`a throw from ${where}: the reply is sent and one fault is counted`, async () => {
			seen.refresh = seen.hit = false;
			const api = await filled();
			hits(api, 10, 20);
			api.to(95);
			seen[where] = true;
			expect(api.hit()).toBe("10.0.20.1");
			seen.refresh = seen.hit = false;
			expect([api.bodies(), api.counters().fault]).toEqual([3, 1]);
		});
	}
});

describe("the refreshes of one network", () => {
	for (const [what, source, started] of [
		["12 clients of one /56 begin 10", (i) => `2001:db8:0:100::${i.toString(16)}`, 10],
		["12 clients of 12 networks begin 12", (i) => `2001:db8:0:${i.toString(16)}00::1`, 12]
	]) {
		it(what, async () => {
			const api = await env({ answers: (question) => part({ answers: [recA(question.name, "203.0.113.7", 100)] }) });
			const clients = Array.from({ length: 12 }, (_, i) => [{ name: `n${i}.example.net.` }, { address: source(i + 1), port: 40000 }]);
			const all = () => {
				for (const [over, from] of clients) api.ask(over, from);
			};
			// filled from one address after another: the network under test has a limit on the calls of its clients too
			for (const [over] of clients) {
				api.ask(over);
				await api.pump();
			}
			// the second and third use of each name; the refreshes the third ones begin are left running
			for (const ms of [10_000, 10_000, 75_000]) {
				api.clock.advance(ms);
				all();
			}
			expect(api.counters().prefetch.started).toBe(started);
		});
	}
});
