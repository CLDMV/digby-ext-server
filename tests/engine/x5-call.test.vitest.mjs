/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x5-call.test.vitest.mjs
 *	@Date: 2026-12-25T20:00:00-08:00 (1798257600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:00:00-08:00 (1798257600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview X5 part A (CLDMV/digby#13, #16): what the engine hands the resolver with a question, and which of its
 * failures are not kept.
 */

import { describe, expect, it } from "vitest";

import { make, NAME } from "../helpers/x6-env.mjs";
import { env, lan, once, out, reject, short } from "../helpers/s7b-env.mjs";
import { hosted } from "../helpers/s3-zones.mjs";

const ask = (name = "www.example.net.") => ({ name });
const throwing = (code) => () => {
	throw code === null ? new Error("no code") : reject(code);
};

describe("X5: what a call is given", () => {
	it("x5-call 1 lan is true for a client on the LAN and false for one outside", async () => {
		const api = await env();
		await once(api, ask(), lan());
		await once(api, ask(), out());
		expect(api.calls.map((call) => call.options.lan)).toEqual([true, false]);
	});

	it("x5-call 2 the deadline is the call's own, on the engine's clock, and the timer fires then", async () => {
		const api = await env();
		api.clock.advance(4000);
		api.ask(ask(), lan(50));
		api.clock.advance(1000);
		api.ask(ask(), lan(51));
		expect(api.calls.length).toBe(1);
		const { options } = api.calls[0];
		expect(options.deadline).toBe(9000);
		api.clock.advance(2999);
		expect([options.signal.aborted, api.channel.sent.length]).toEqual([false, 0]);
		api.clock.advance(1);
		expect(options.signal.aborted).toBe(true);
	});

	it("x5-call 3 asker is the client's address as the engine writes it, the starter's for a joined call", async () => {
		const api = await env();
		api.ask(ask("a.example.net."), lan(50));
		api.ask(ask("a.example.net."), lan(51));
		api.ask(ask("b.example.net."), { address: "2001:db8::5", port: 40000 });
		api.ask(ask("c.example.net."), { address: "::ffff:10.0.10.60", port: 40000 });
		expect(api.calls.map((call) => call.options.asker)).toEqual(["10.0.10.50", "2001:db8:0:0:0:0:0:5", "10.0.10.60"]);
	});

	it("x5-call 4 fresh is true for an early refresh and false for every other call", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20, 95]) {
			api.to(at);
			api.hit();
		}
		expect(api.calls.map((call) => call.options.fresh)).toEqual([false, true]);
	});
});

describe("X5: failures that are not kept", () => {
	it.each([
		["unready", "2 [14]"],
		["busy", "2 []"],
		["loop", "2 []"]
	])("x5-call 5 %s: SERVFAIL, and the same name is asked again at once", async (code, reply) => {
		const api = await env({ zones: [hosted("example.com.", {})] });
		const give = throwing(code);
		expect([await once(api, ask(), lan(), give), await once(api, ask(), lan(), give), api.calls.length]).toEqual([reply, reply, 2]);
	});

	it.each([
		["timeout", "2 [22]"],
		["unreachable", "2 [23]"],
		["bogus", "2 [6]"],
		["limit", "2 []"],
		["failed", "2 []"],
		["address", "2 []"],
		["read-only", "2 []"],
		[null, "2 []"]
	])("x5-call 6 %s is kept for cache.failure", async (code, reply) => {
		const api = await env();
		const give = throwing(code);
		expect([await once(api, ask(), lan(), give), await once(api, ask(), lan(), give), api.calls.length]).toEqual([reply, reply, 1]);
		api.clock.advance(5001);
		await once(api, ask(), lan(), give);
		expect(api.calls.length).toBe(2);
	});

	it("x5-call 7 an expired answer is still sent for unready, and the next question asks again", async () => {
		const api = await make();
		await api.fill();
		api.to(101);
		for (let i = 0; i < 2; i++) {
			api.ask({ name: NAME }, lan());
			await api.fail("unready");
		}
		expect(api.replies().slice(1).map((reply) => [reply.error, reply.answers])).toEqual([
			[[3], [`${NAME} 30 A 10.0.20.1`]],
			[[3], [`${NAME} 30 A 10.0.20.1`]]
		]);
		expect(api.calls.length).toBe(3);
	});

	it("x5-call 8 a refresh rejected with unready leaves the entry, put off for stale.retry", async () => {
		const api = await make({ ttl: 1000 });
		await api.fill();
		for (const at of [10, 20, 950]) {
			api.to(at);
			api.hit();
		}
		expect(api.calls.length).toBe(2);
		await api.fail("unready");
		for (const at of [955, 979]) {
			api.to(at);
			expect(api.hit()).toBe("10.0.20.1");
		}
		expect(api.calls.length).toBe(2);
		api.to(981);
		api.hit();
		expect(api.calls.length).toBe(3);
	});

	it("x5-call 9 a call that asked address too much keeps nothing, unready included", async () => {
		const api = await env({
			zones: [hosted("example.com.", {})],
			begin: (question, options) => {
				for (let i = 0; i < 70; i++) options.address(`h${i}.example.com.`, null);
			}
		});
		await once(api, ask(), lan(), throwing("unready"));
		expect(api.engine.status().cache.entries).toBe(0);
		await once(api, ask(), lan(), throwing("unready"));
		expect(api.calls.length).toBe(2);
	});

	it("x5-call 10 no resolver and a resolver that is never ready send the same octets", async () => {
		const octets = async (api) => {
			for (let i = 0; i < 2; i++) await once(api, ask(), lan(), throwing("unready"));
			return api.channel.sent.map((sent) => Buffer.from(sent.bytes).toString("hex"));
		};
		const without = await env({ resolver: false });
		const unready = await env();
		const expected = await octets(without);
		expect(expected.length).toBe(2);
		expect(await octets(unready)).toEqual(expected);
		expect(short(unready.last())).toBe("2 [14]");
	});
});
