/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x6-privacy.test.vitest.mjs
 *	@Date: 2026-12-25T15:10:57-08:00 (1798240257)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:10:57-08:00 (1798240257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row Z5 of early refresh (CLDMV/digby#112): the question that goes out carries the rights of the client whose
 * question set it off, and only that client's entry is renewed.
 */

import { describe, expect, it } from "vitest";

import { LANC, OUT, OUT_SAME, edns, env, hosted, lan, once, values } from "../helpers/s7b-env.mjs";
import { host, indexOf, routed } from "../helpers/s3-zones.mjs";
import { make, lives } from "../helpers/x6-env.mjs";

/** `10.0.10.x` is on the LAN, `10.0.11.x` outside, `10.0.12.x` outside but in the LAN's view. */
const views = Object.freeze({ version: 1, classify: (address) => (address.startsWith("10.0.11.") ? OUT : address.startsWith("10.0.12.") ? OUT_SAME : LANC) });
const WHERE = ["10.0.10.50", "10.0.11.50", "10.0.12.50"];
/** A name the forward zone takes, and one that goes the public way: two routes. */
const ASKED = ["www.corp.example.com.", "www.example.net."];

/** Every mix of where a client is, the route, DO and CD. */
const CLIENTS = WHERE.flatMap((address) =>
	ASKED.flatMap((name) =>
		[false, true].flatMap((dnssecOk) => [false, true].map((cd) => ({ label: `${address} ${name} DO=${dnssecOk} CD=${cd}`, source: { address, port: 40000 }, over: { name, edns: edns({ dnssecOk }), cd } })))
	)
);

/** A forward zone for both views, and a zone that only the LAN may know of. */
const zones = () => [routed("corp.example.com.", "forward", { views: ["lan", "guest"] }), hosted("private.example.org.", { "h.private.example.org.": host("10.0.40.1") }, { hidden: true })];

/** What a call may do: what the resolver is told, and whether it stops at a name only the LAN may know of. */
const rights = ({ question, options }) => ({
	name: question.name,
	view: options.view,
	route: options.route?.zone ?? null,
	dnssec: options.dnssec,
	isolated: options.isolated,
	private: options.stop("h.private.example.org.")
});

describe("Z5 the question carries the rights of the client who set it off", () => {
	for (const [i, who] of CLIENTS.entries()) {
		it(who.label, async () => {
			const api = await make({ views, zones: zones() });
			const ask = async (client) => {
				await once(api, client.over, client.source);
				return values(api.last())[0];
			};
			const first = [];
			for (const client of CLIENTS) first.push(await ask(client));
			expect(api.calls.length).toBe(CLIENTS.length);
			expect(new Set(first).size).toBe(CLIENTS.length);
			for (const at of [10, 20, 95]) {
				api.to(at);
				api.ask(who.over, who.source);
			}
			expect(api.calls.length).toBe(CLIENTS.length + 1);
			expect(rights(api.calls[CLIENTS.length])).toEqual(rights(api.calls[i]));
			await api.release();
			api.to(96);
			const then = [];
			for (const client of CLIENTS) then.push(await ask(client));
			expect(then).toEqual(first.map((value, j) => (j === i ? `10.0.20.${CLIENTS.length + 1}` : value)));
			expect(api.calls.length).toBe(CLIENTS.length + 1);
		});
	}

	it("the twenty-four are not all alike: the routes, the views and what they may know differ", async () => {
		const api = await make({ views, zones: zones() });
		for (const client of CLIENTS) await once(api, client.over, client.source);
		const different = new Set(api.calls.map((call) => JSON.stringify(rights(call))));
		// three places, two routes, DO and CD: nothing else tells two of them apart
		expect(different.size).toBe(24);
		expect(new Set(api.calls.map((call) => rights(call).route)).size).toBe(2);
		expect(new Set(api.calls.map((call) => rights(call).private)).size).toBe(2);
	});

	it("not those of whoever stored the entry: the zones of the client who sets it off", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20]) {
			api.to(at);
			api.hit();
		}
		api.push(indexOf([hosted("later.example.org.", { "h.later.example.org.": host("10.0.40.2") })]));
		api.to(95);
		api.hit();
		expect(api.calls.length).toBe(2);
		expect(api.calls[0].options.stop("h.later.example.org.")).toBe(false);
		expect(api.calls[1].options.stop("h.later.example.org.")).toBe(true);
	});

	it("not those of whoever stored the entry: an internal client's answer, asked again for one that is not", async () => {
		const inside = Object.freeze({ view: "lan", recursion: true, internal: true, isLan: true });
		const api = await env({ views: Object.freeze({ version: 1, classify: (address) => (address === "10.0.10.99" ? inside : LANC) }), answers: lives(100) });
		const names = Array.from({ length: 11 }, (_, i) => `n${i}.example.com.`);
		for (const name of names) await once(api, { name }, lan(99));
		let at = 0;
		for (const second of [10, 20, 95]) {
			api.clock.advance((second - at) * 1000);
			at = second;
			for (const name of names) api.ask({ name }, lan(50));
		}
		// ten for a client that is not internal, whoever stored the answers
		expect(api.calls.length).toBe(names.length + 10);
		expect(api.counters().prefetch).toEqual({ started: 10, failed: 0, skipped: 1 });
		api.engine.close();
	});
});
