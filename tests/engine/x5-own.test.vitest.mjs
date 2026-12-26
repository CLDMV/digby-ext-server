/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x5-own.test.vitest.mjs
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
 * @fileoverview X5 part A, E3 (CLDMV/digby#13, #16): Digby's own packets that come back.
 */

import { describe, expect, it } from "vitest";

import { createEngine } from "../../src/lib/engine/engine.mjs";
import { cookie, TO } from "../helpers/engine-env.mjs";
import { host } from "../helpers/s3-zones.mjs";
import { bytesOf, edns, env, hosted, LANC, lan, short, shown, wire } from "../helpers/s7b-env.mjs";

const ZONES = [hosted("example.com.", { "h.example.com.": host("10.0.10.20") })];
const TRANSPORTS = ["udp", "tcp", "tls", "https"];
const withOwn = (own, more = {}) => env({ zones: ZONES, create: (args) => createEngine({ ...args, own }), ...more });

/** A channel of the engine over one transport, with what it sent. */
function channel(api, transport) {
	const sent = [];
	const receive = api.engine.open({
		listener: "lan",
		transport,
		send: (bytes) => {
			sent.push(bytes);
			return true;
		}
	});
	return { sent, ask: (over, source = lan()) => receive(bytesOf({ id: 77, edns: edns(), ...over }), source, TO) };
}

describe("X5: own", () => {
	it("x5-own P20 a packet of ours is dropped, whatever it asks, over every transport", async () => {
		let mine = false;
		const api = await withOwn(() => mine);
		api.ask({ name: "mem.example.net." });
		await api.pump();
		mine = true;
		for (const transport of TRANSPORTS) {
			const open = channel(api, transport);
			for (const name of ["h.example.com.", "mem.example.net.", "new.example.net."]) open.ask({ name });
			expect([transport, open.sent.length]).toEqual([transport, 0]);
		}
		expect([api.calls.length, api.counters().dropped.own, api.engine.status().pending.total]).toEqual([1, 12, 0]);
		expect(TRANSPORTS.map((transport) => api.counters().queries[transport])).toEqual([4, 3, 3, 3]);
	});

	it("x5-own P20-2 with RD and without", async () => {
		const api = await withOwn(() => true);
		for (const rd of [false, true]) api.ask({ name: "h.example.com.", rd });
		expect([api.channel.sent.length, api.counters().dropped.own]).toEqual([0, 2]);
	});

	it("x5-own P20c back: SERVFAIL at once, without joining the call for the same name", async () => {
		const api = await withOwn((data, from) => (from.address === "10.0.10.1" ? "back" : false));
		api.ask({ name: "www.example.net." }, lan(50));
		const router = channel(api, "udp");
		router.ask({ name: "www.example.net.", edns: edns({ options: [cookie()] }) }, lan(1));
		expect(router.sent.length).toBe(1);
		const reply = wire.decode(router.sent[0]);
		const echoed = reply.edns.options.find((option) => option.code === 10);
		expect([reply.id, reply.rcode, reply.questions[0].name, [...echoed.client]]).toEqual([77, 2, "www.example.net.", [...cookie().client]]);
		expect([api.calls.length, api.engine.status().pending.total]).toEqual([1, 1]);
		await api.pump();
		expect(short(api.last())).toBe("0 [] 203.0.113.7");
	});

	it("x5-own P20e an internal address behind the router is not held back by the limit for errors", async () => {
		const views = Object.freeze({ version: 1, classify: (address) => (address === "10.0.10.1" ? Object.freeze({ ...LANC, internal: true }) : LANC) });
		const api = await withOwn(() => "back", { views, policy: { rrl: { rate: 5, slip: 0 } } });
		const internal = channel(api, "udp");
		const other = channel(api, "udp");
		for (let i = 0; i < 60; i++) internal.ask({ name: "h.example.com." }, lan(1));
		for (let i = 0; i < 60; i++) other.ask({ name: "h.example.com." }, lan(2));
		expect([internal.sent.length, other.sent.length, shown(internal.sent[0]).rcode]).toEqual([60, 5, 2]);
	});

	it("x5-own 5 an own that throws or answers something else counts one fault and the query is answered", async () => {
		const answers = [
			() => {
				throw new Error("own");
			},
			() => Promise.resolve(true),
			() => Promise.reject(new Error("own")),
			() => undefined,
			() => "yes"
		];
		let next = null;
		const api = await withOwn(() => next());
		const replies = [];
		for (const answer of answers) {
			next = answer;
			api.ask({ name: "h.example.com." });
			replies.push(short(api.last()));
		}
		await api.pump();
		expect(replies).toEqual(Array.from(answers, () => "0 [] 10.0.10.20"));
		expect([api.channel.sent.length, api.counters().fault]).toEqual([5, 5]);
	});

	it("x5-own 6 own is not asked about a malformed packet, a response or another opcode", async () => {
		let asked = 0;
		const api = await withOwn(() => {
			asked++;
			return true;
		});
		const response = Uint8Array.from(bytesOf({ name: "h.example.com." }));
		response[2] |= 0x80;
		api.channel.raw(new Uint8Array(5), lan());
		api.channel.raw(response, lan());
		api.ask({ name: "h.example.com.", opcode: 4 });
		api.channel.raw(Uint8Array.from(bytesOf({ name: "h.example.com." })).subarray(0, 14), lan());
		expect(api.replies().map((reply) => reply.rcode)).toEqual([4, 1]);
		expect([asked, api.counters().dropped.malformed, api.counters().dropped.response]).toEqual([0, 1, 1]);
	});

	it("x5-own 7 own gets the query's octets and from, once, also for a query that waits", async () => {
		const seen = [];
		const api = await withOwn((data, from) => {
			seen.push([data, from]);
			return false;
		});
		const data = bytesOf({ id: 5, name: "www.example.net.", edns: edns() });
		const from = lan();
		api.channel.raw(data, from);
		await api.pump();
		expect([api.channel.sent.length, seen.length]).toEqual([1, 1]);
		expect(seen[0][0]).toBe(data);
		expect(seen[0][1]).toBe(from);
	});

	it("x5-own 8 an own that says false changes no octet", async () => {
		const octets = async (api) => {
			for (const name of ["h.example.com.", "www.example.net.", "www.example.net.", "no.example.com."]) {
				api.ask({ name });
				await api.pump();
			}
			return api.channel.sent.map((sent) => Buffer.from(sent.bytes).toString("hex"));
		};
		const without = await octets(await env({ zones: ZONES }));
		expect(without.length).toBe(4);
		expect(await octets(await withOwn(() => false))).toEqual(without);
	});
});
