/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e11-engine.test.vitest.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Who asks, through the engine (CLDMV/digby#113): which questions count, what a refusal and a limit are, and what
 * `status` then says. Rows A1 to A4, A6, A7, A9, A10, A12 to A14 and A21 of the brief.
 */

import { describe, expect, it, vi } from "vitest";
import { HOME, MINUTE, NOREC, PUBLIC, SHUT, viewsOf } from "../helpers/askers-env.mjs";
import { bytesOf, edns, env, lan, once, OPEN } from "../helpers/s7b-env.mjs";
import { host, hosted } from "../helpers/s3-zones.mjs";
import { createTransport } from "../helpers/transport.mjs";

const zones = () => [hosted("example.com.", { "www.example.com.": host("10.0.10.7") })];
const HERE = { name: "www.example.com." };
const AWAY = { name: "www.example.net." };
const ROUTER = lan(1);
const only = (client, version = 1) => viewsOf(() => client, version);
const make = (client, more = {}) => env({ zones: zones(), views: only(client), ...more });
const askers = (api) => api.engine.status().askers;
const named = (api) => askers(api).strangers.map((one) => one.address);

/** `times` questions that are answered from the zones. */
const flood = (api, times, source = ROUTER) => {
	for (let i = 0; i < times; i++) api.ask(HERE, source);
};

describe("who is a stranger", () => {
	it("A1 names a router that was refused, after its first question", async () => {
		const api = await make(SHUT);
		expect(await once(api, AWAY, ROUTER)).toBe("5 []");
		expect(askers(api)).toEqual({ strangers: [{ address: "10.0.10.1", listener: "lan", asked: 1, refused: true, reason: "outside", since: api.clock.wall() }], kept: 1, missed: 0 });
	});

	it("A2 names one that is answered after its 51st question in ten minutes", async () => {
		const api = await make(PUBLIC);
		flood(api, 50);
		expect(api.replies()).toHaveLength(50);
		expect(named(api)).toEqual([]);
		flood(api, 1);
		expect(askers(api).strangers).toMatchObject([{ address: "10.0.10.1", asked: 51, refused: false, reason: "outside" }]);
	});

	it("A3 never names a public address, and keeps none", async () => {
		const api = await make(SHUT);
		for (let i = 0; i < 60; i++) await once(api, AWAY, { address: "203.0.113.9", port: 40000 });
		expect(askers(api)).toEqual({ strangers: [], kept: 0, missed: 0 });
	});

	it("A4 doesn't name a client that is inside", async () => {
		const api = await make(HOME);
		flood(api, 200);
		expect(askers(api)).toEqual({ strangers: [], kept: 1, missed: 0 });
	});

	for (const [how, slip] of [["drop", 0], ["slip", 1]]) {
		it(`A6 names one whose answer the limit held back (${how})`, async () => {
			const api = await make(PUBLIC, { policy: { rrl: { rate: 1, slip } } });
			flood(api, 1);
			expect(named(api)).toEqual([]);
			flood(api, 1);
			expect([api.counters().dropped.limited, api.counters().truncated.limited]).toEqual([1 - slip, slip]);
			expect(askers(api).strangers).toMatchObject([{ address: "10.0.10.1", asked: 2, refused: true }]);
		});
	}

	it("A7 names one in an internal view that may not use recursion, with that reason", async () => {
		const api = await make(NOREC);
		expect(await once(api, AWAY, ROUTER)).toBe("5 []");
		expect(askers(api).strangers).toMatchObject([{ address: "10.0.10.1", refused: true, reason: "recursion" }]);
	});

	it("A12 counts a question that waits for the resolver once", async () => {
		const api = await make(PUBLIC);
		for (let i = 0; i < 30; i++) await once(api, { name: `n${i}.example.net.` }, ROUTER);
		expect(api.calls).toHaveLength(30);
		expect(named(api)).toEqual([]);
		flood(api, 21);
		expect(askers(api).strangers).toMatchObject([{ asked: 51 }]);
	});

	it("A13 takes no refusal from an error that says nothing about names", async () => {
		const api = await make(PUBLIC);
		expect(await once(api, { name: "example.com.", type: 252 }, ROUTER)).toMatch(/^5 /);
		expect(await once(api, { name: "www.example.com.", cls: 3 }, ROUTER)).toMatch(/^5 /);
		expect(askers(api)).toEqual({ strangers: [], kept: 1, missed: 0 });
	});

	it("A13 counts no lookup and no early refresh", async () => {
		const shut = await make(SHUT);
		expect((await shut.engine.lookup({ name: AWAY.name, type: 1, client: "10.0.10.1", listener: "lan" })).rcode).toBe(5);
		expect(askers(shut)).toEqual({ strangers: [], kept: 0, missed: 0 });

		const api = await make(PUBLIC);
		for (let i = 0; i < 3; i++) await once(api, AWAY, ROUTER);
		api.clock.advance(275_000);
		await once(api, AWAY, ROUTER);
		// the answer was popular and nearly over: the second call is the refresh
		expect(api.calls).toHaveLength(2);
		flood(api, 46);
		expect(named(api)).toEqual([]);
		flood(api, 1);
		expect(askers(api).strangers).toMatchObject([{ asked: 51 }]);
	});

	it("A13 counts no packet of Digby's own that comes back, and takes no refusal from its limit", async () => {
		const { createEngine } = await import("../../src/lib/engine/engine.mjs");
		let back = true;
		const api = await make(PUBLIC, { policy: { rrl: { rate: 1, slip: 0 } }, create: (args) => createEngine({ ...args, own: () => (back ? "back" : false) }) });
		flood(api, 60);
		expect(api.counters().dropped.limited).toBeGreaterThan(0);
		expect(askers(api)).toEqual({ strangers: [], kept: 0, missed: 0 });
		back = false;
		flood(api, 1);
		back = true;
		flood(api, 60);
		expect(askers(api)).toEqual({ strangers: [], kept: 1, missed: 0 });
	});

	it("A14 has one text for one address, and an entry for each listener", async () => {
		const api = await make(SHUT);
		const send = (address, listener = "lan") => createTransport(api.engine).udp({ listener }).raw(bytesOf({ ...AWAY, edns: edns() }), { address, port: 40000 });
		send("::ffff:10.0.10.1");
		send("10.0.10.1");
		send("fe80::1%eth0");
		send("10.0.10.1", "guest");
		const list = askers(api).strangers.map((one) => `${one.address} ${one.listener} ${one.asked}`);
		expect(list.sort()).toEqual(["10.0.10.1 guest 1", "10.0.10.1 lan 2", "fe80:0:0:0:0:0:0:1 lan 1"]);
	});
});

describe("a change of the views", () => {
	it("A9 shows before the address asks again", async () => {
		const api = await make(HOME);
		flood(api, 60, ROUTER);
		flood(api, 40, lan(2));
		expect(named(api)).toEqual([]);
		api.views(only(PUBLIC, 2));
		expect(askers(api).strangers).toMatchObject([{ address: "10.0.10.1", asked: 60, refused: false, reason: "outside" }]);
		expect(askers(api).strangers).toHaveLength(1);
	});

	it("A10 takes an address off when it is inside again, with what made it a stranger", async () => {
		const api = await make(HOME);
		flood(api, 20);
		api.clock.advance(5 * MINUTE);
		flood(api, 40);
		api.views(only(PUBLIC, 2));
		expect(named(api)).toEqual(["10.0.10.1"]);
		api.views(only(HOME, 3));
		expect(named(api)).toEqual([]);
		api.clock.advance(5 * MINUTE);
		api.views(only(PUBLIC, 4));
		expect(named(api)).toEqual([]);
	});

	it("A10 forgets a refusal when the address is inside again", async () => {
		const api = await make(SHUT);
		await once(api, AWAY, ROUTER);
		api.views(only(HOME, 2));
		expect(named(api)).toEqual([]);
		api.views(only(SHUT, 3));
		expect(named(api)).toEqual([]);
	});
});

describe("what is kept", () => {
	it("A21 holds addresses and counts, never a name", async () => {
		const logged = ["log", "info", "warn", "error", "debug"].map((level) => vi.spyOn(console, level));
		const api = await make(HOME, { policy: OPEN });
		for (let i = 0; i < 60; i++) await once(api, { name: "zz-marked-name.example.net." }, ROUTER);
		await once(api, HERE, lan(2));
		api.views(only(SHUT, 2));
		await once(api, { name: "zz-marked-name.example.org." }, lan(2));
		const { askers: list } = api.engine.status();
		expect(list.strangers).toHaveLength(2);
		for (const one of list.strangers) expect(Object.keys(one)).toEqual(["address", "listener", "asked", "refused", "reason", "since"]);
		expect(JSON.stringify(list)).not.toContain("marked");
		expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain("marked");
		for (const spy of logged) spy.mockRestore();
	});
});
