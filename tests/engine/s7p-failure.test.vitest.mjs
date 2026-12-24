/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7p-failure.test.vitest.mjs
 *	@Date: 2026-12-23T18:00:00-08:00 (1798077600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T18:00:00-08:00 (1798077600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slice S7p of CLDMV/digby#13, MEDIUM 3 of the S7 design review: a failed result carries the zones index its call
 * began with (`zones`, null when there is none), so that a caller can tell a failure of a call that began under older zones from
 * one that belongs to its own. A stored failure that is found again carries the index of the query that found it. No sleeps.
 */

import { describe, expect, it } from "vitest";
import { createMiss } from "../../src/lib/engine/miss.mjs";
import { ask, good, make } from "../helpers/miss-env.mjs";

const HOST = "ns1.lan.example.com.";
const inside = () => ({ addresses: ["10.0.10.53"] });
const hidden = () => ({ addresses: [] });

describe("S7p a failure carries the index its call began with (MEDIUM 3)", () => {
	it("7p.20 the query that started the call gets its own index back", async () => {
		const env = make();
		const zones = {};
		const pending = ask(env, { zones });
		env.calls[0].fail("timeout");
		const result = await pending;
		expect(result).toMatchObject({ status: "failed", reason: "failed", code: "timeout" });
		expect(result.zones).toBe(zones);
	});

	it("7p.21 a query that joined a call under older zones gets the index of the call, not its own (p2)", async () => {
		const env = make();
		const older = {};
		const newer = {};
		const first = ask(env, { zones: older, from: "10.0.10.50" });
		const joined = ask(env, { zones: newer, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(1);
		env.calls[0].fail("timeout");
		expect((await first).zones).toBe(older);
		const result = await joined;
		expect(result.status).toBe("failed");
		expect(result.zones).toBe(older);
		expect(result.zones).not.toBe(newer);
	});

	it("7p.22 every way a call can fail carries it: a rejection, a call's own deadline, an answer that is not well formed, and a thrown look", async () => {
		for (const how of ["reject", "deadline", "malformed", "look"]) {
			const env = make();
			const zones = {};
			const pending = ask(env, { zones });
			if (how === "reject") env.calls[0].fail("unreachable");
			else if (how === "deadline") env.clock.advance(env.policy.pending.deadline + 1);
			else if (how === "malformed") env.calls[0].done({ rcode: 0 });
			else {
				env.cache.lookup = () => {
					throw new Error("look failed");
				};
				env.calls[0].fail("timeout");
			}
			const result = await pending;
			expect(result.status, how).toBe("failed");
			expect(result.zones, how).toBe(zones);
		}
	});

	it("7p.23 a read-only lookup that fails carries it too", async () => {
		const env = make();
		const zones = {};
		const pending = ask(env, { zones, isolated: true });
		env.calls[0].fail("read-only");
		const result = await pending;
		expect(result).toMatchObject({ status: "failed", code: "read-only" });
		expect(result.zones).toBe(zones);
	});

	it("7p.24 a failure that has no call has none: a limit, a deadline that has passed, a closed engine, no resolver", async () => {
		const limited = make({ pending: { client: 1 } });
		const held = ask(limited, { zones: {}, from: "10.0.10.50" });
		const over = await ask(limited, { zones: {}, name: "other.example.net.", from: "10.0.10.50" });
		expect(over).toMatchObject({ status: "failed", reason: "limit", zones: null });
		limited.miss.close();
		expect(await held).toMatchObject({ status: "failed", reason: "closed", zones: null });
		const late = make();
		expect(await ask(late, { zones: {}, deadline: late.clock.now() })).toMatchObject({ status: "failed", reason: "deadline", zones: null });
		late.miss.close();
		expect(await ask(late, { zones: {}, name: "y.example.net." })).toMatchObject({ status: "failed", reason: "closed", zones: null });
		const env = make();
		const none = createMiss({ stats: env.stats, clock: env.clock, timers: env.clock.timers, policy: env.policy, cache: env.cache, resolve: null });
		const result = await none.fetch({ key: "k", question: { name: "n.example.net.", type: 1, class: 1 }, route: null, client: { view: "lan", isLan: true, internal: false, address: "10.0.10.50" }, strict: 0, zones: {}, dnssec: { wanted: false, unchecked: false }, stop: () => false, address: () => null });
		expect(result).toMatchObject({ status: "failed", reason: "not-ready", zones: null });
	});

	it("7p.25 a failure that is found again carries the index of the query that found it, because the cache checked it against that query's zones", async () => {
		const env = make();
		const first = {};
		const pending = ask(env, { zones: first });
		env.calls[0].fail("timeout");
		expect((await pending).zones).toBe(first);
		const second = {};
		const again = await ask(env, { zones: second, from: "10.0.10.51" });
		expect(env.calls).toHaveLength(1);
		expect(again).toMatchObject({ status: "failed", reason: "stored" });
		expect(again.zones).toBe(second);
	});

	it("7p.26 the same when the failed call asked address: a stored failure that still holds carries the new index, one that does not is asked again", async () => {
		const env = make();
		const pending = ask(env, { zones: {}, address: inside });
		env.calls[0].options.address(HOST, null);
		env.calls[0].fail("timeout");
		await pending;
		const second = {};
		const same = await ask(env, { zones: second, address: inside, from: "10.0.10.51" });
		expect(same).toMatchObject({ status: "failed", reason: "stored" });
		expect(same.zones).toBe(second);
		expect(env.calls).toHaveLength(1);
		const third = {};
		const other = ask(env, { zones: third, address: hidden, from: "10.0.10.52" });
		expect(env.calls).toHaveLength(2);
		env.calls[1].done(good());
		expect((await other).status).toBe("ok");
	});
});
