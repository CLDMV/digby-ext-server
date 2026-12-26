/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s10-lookup.test.vitest.mjs
 *	@Date: 2026-12-25T20:32:49-08:00 (1798259569)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:32:49-08:00 (1798259569)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `lookup` in the engine (CLDMV/digby#13, slice S10, section 12.3): what it refuses, whose eyes it looks through,
 * what it does beside a client's question, and what happens to the engine while it waits.
 */

import { describe, expect, it } from "vitest";
import { down, edns, env, hosted, plain, short } from "../helpers/s7b-env.mjs";
import { alias, cut, heldIndex, host, indexOf, part, recA, recSoa, routed } from "../helpers/s3-zones.mjs";
import { A, APP, line, looked, named, question, told, world } from "../helpers/s10-env.mjs";

const OWN = "h.example.com.";
const ZONES = [hosted("example.com.", { [OWN]: host("10.0.10.20"), "out.example.com.": alias(APP) })];
/** A resolver that may send nothing. */
const readOnly = () => {
	throw Object.assign(new Error("Nothing may be sent."), { code: "read-only" });
};
/** `count` A records: about 16 octets each in a reply. */
const many = (count) => (q) => part({ answers: Array.from({ length: count }, (_, i) => recA(q.name, `10.0.${1 + Math.floor(i / 200)}.${i % 200}`)) });

describe("lookup: what it refuses", () => {
	it("needs a client or a view, and an address for a client", async () => {
		const api = await world({ zones: ZONES });
		await expect(api.engine.lookup({ name: OWN, type: A })).rejects.toMatchObject({ code: "BAD_REQUEST", field: "client" });
		for (const client of ["nope", "", "10.0.10.300"]) await expect(looked(api, { name: OWN, client })).rejects.toMatchObject({ code: "BAD_REQUEST", field: "client" });
	});

	it("knows a view by its own name only", async () => {
		const api = await world({ zones: ZONES });
		for (const view of ["nowhere", "__proto__", "constructor", "toString"]) await expect(looked(api, { name: OWN, view })).rejects.toMatchObject({ code: "UNKNOWN_VIEW", field: "view" });
	});

	it("looks up no type that isn't asked of a server", async () => {
		const api = await world({ zones: ZONES });
		for (const type of [0, 41, 249, 250, 251, 252, 253, 254, 65535]) await expect(looked(api, { name: OWN, type })).rejects.toMatchObject({ code: "BAD_TYPE", field: "type" });
		expect(api.calls).toHaveLength(0);
	});

	it("is not ready without both snapshots", async () => {
		const api = await world({ zones: ZONES });
		api.views(null);
		await expect(looked(api, { name: OWN })).rejects.toMatchObject({ code: "NOT_READY" });
		api.views(named());
		api.push(null);
		await expect(looked(api, { name: OWN })).rejects.toMatchObject({ code: "NOT_READY" });
	});
});

describe("lookup: kept inside our own zones (`outside: false`)", () => {
	const DS = 43;
	const OURS = [
		hosted("example.com.", { [OWN]: host("10.0.10.20"), "out.example.com.": alias(APP), "sub.example.com.": cut("ns1.example.org.") }),
		routed("corp.example.net."),
		hosted("home.arpa.")
	];

	it("refuses whatever the memory or a server would have to answer, in the same words, and asks nobody", async () => {
		const api = await world({ zones: OURS });
		// kept: the first name below, and what the CNAME leads to
		await api.answer({ name: APP });
		const asked = [{}, { recurse: false }, { name: "other.example.net." }, { name: "other.example.net.", recurse: false }, { name: "out.example.com." }, { name: "h.sub.example.com." }, { name: "h.corp.example.net." }, { name: "home.arpa.", type: DS, dnssec: true }];
		const said = [];
		for (const over of asked) said.push(await looked(api, { ...over, outside: false }).then(() => `answered ${JSON.stringify(over)}`, (err) => `${err.code} ${err.message}`));
		expect([...new Set(said)]).toEqual(["PERMISSION_DENIED only an administrator may look up what your own zones don't answer by themselves"]);
		expect(api.calls).toHaveLength(1);
	});

	it("answers what the zones answer, for every view", async () => {
		const api = await world({ zones: OURS });
		const said = async (over) => line(await looked(api, { ...over, outside: false }));
		expect(await said({ name: OWN })).toBe("0 [] 10.0.10.20");
		expect(await said({ name: OWN, view: "guest" })).toBe("0 [] 10.0.10.20");
		expect(await said({ name: "nothere.example.com." })).toBe("3 []");
		// the chain ends at the zone's edge without RD, and a view without recursion is refused every outside name, kept or not
		expect(await said({ name: "out.example.com.", recurse: false })).toBe("0 [] www.example.net.");
		expect(await said({ view: "guest" })).toBe("5 []");
		expect(api.calls).toHaveLength(0);
	});
});

describe("lookup: beside a client's question", () => {
	it("shows the zone's own answer where only the proof from outside can't be asked for, as a client gets it", async () => {
		const DS = { name: "home.arpa.", type: 43 };
		const api = await world({ zones: [hosted("home.arpa.")], answers: () => part({ authorities: [recSoa("arpa.", 1)] }) });
		const reply = await looked(api, { ...DS, dnssec: true }, readOnly);
		api.ask({ ...DS, edns: edns({ dnssecOk: true }) });
		await api.pump(readOnly);
		expect(api.calls.map((call) => call.options.isolated)).toEqual([true, false]);
		expect(told(reply)).toEqual(api.last());
		expect([reply.rcode, reply.source, reply.zone]).toEqual([0, "zone", "home.arpa."]);
		// with an expired proof in the memory a client is given that one, which a lookup doesn't show: it is refused
		api.engine.cache.flush({});
		await api.answer({ ...DS, edns: edns({ dnssecOk: true }) });
		api.clock.advance(60_000);
		await expect(looked(api, { ...DS, dnssec: true }, readOnly)).rejects.toMatchObject({ code: "READ_ONLY", cached: { expired: expect.any(Number) } });
	});

	it("is told READ_ONLY with the resolver's words, while the client's own question is answered and kept", async () => {
		const api = await world();
		const out = api.engine.lookup(question());
		const failed = expect(out).rejects.toMatchObject({ code: "READ_ONLY", message: "Nothing may be sent." });
		api.ask({ name: APP });
		expect(api.calls.map((call) => call.options.isolated)).toEqual([true, false]);
		await api.release((call) => call.options.isolated, readOnly);
		await api.release();
		await failed;
		expect(api.replies().map(short)).toEqual(["0 [] 203.0.113.7"]);
		expect(api.engine.cache.dump().entries.map((entry) => entry.rcode)).toEqual([0]);
	});

	it("waits for a client's call, and takes a kept answer, with no call of its own", async () => {
		const api = await world();
		api.ask({ name: APP });
		const out = api.engine.lookup(question());
		await api.pump();
		expect(line(await out)).toBe("0 [] 203.0.113.7");
		expect(api.calls).toHaveLength(1);
		const again = await looked(api);
		expect([line(again), again.source, api.calls.length]).toEqual(["0 [] 203.0.113.7", "cache", 1]);
	});

	it("asks without joining anybody, and takes 20 at once", async () => {
		const api = await world();
		const waiting = Array.from({ length: 20 }, (_, i) => api.engine.lookup(question({ name: `n${i}.example.net.` })));
		await expect(api.engine.lookup(question({ name: "more.example.net." }))).rejects.toMatchObject({ code: "BUSY" });
		expect(api.calls).toHaveLength(20);
		await api.release((call) => call.n === 1);
		const next = api.engine.lookup(question({ name: "next.example.net." }));
		expect(api.calls).toHaveLength(21);
		await api.pump();
		expect((await Promise.all([...waiting, next])).map((reply) => reply.rcode)).toEqual(Array(21).fill(0));
	});
});

describe("lookup: what changes while it waits", () => {
	it("answers by the zones of now: a hold that came", async () => {
		const api = await world({ zones: ZONES });
		const out = api.engine.lookup(question({ name: "out.example.com." }));
		api.push(heldIndex(indexOf(ZONES), [{ zone: "example.com.", everyone: true }]));
		await api.pump();
		expect(line(await out)).toBe("2 [14]");
	});

	it("answers by the views of now: recursion that was taken away", async () => {
		const api = await world();
		const out = api.engine.lookup(question());
		api.views(named({ version: 2, lan: Object.freeze({ view: "lan", recursion: false, internal: false, isLan: true }) }));
		await api.pump();
		const reply = await out;
		expect([reply.rcode, reply.recursion, reply.answers]).toEqual([5, false, []]);
	});

	it("is NOT_READY when the engine closes, before and while it waits", async () => {
		const api = await world();
		const out = api.engine.lookup(question());
		const failed = expect(out).rejects.toMatchObject({ code: "NOT_READY" });
		api.engine.close();
		await api.pump();
		await failed;
		await expect(api.engine.lookup(question())).rejects.toMatchObject({ code: "NOT_READY" });
	});

	it("still answers when the policy changes or the memory is flushed", async () => {
		const api = await world();
		const first = api.engine.lookup(question());
		api.engine.configure({ rrl: { rate: 0 }, edns: { size: 1400 } });
		await api.pump();
		expect(line(await first)).toBe("0 [] 203.0.113.7");
		const second = api.engine.lookup(question());
		api.engine.cache.flush({});
		await api.pump();
		expect(line(await second)).toBe("0 [] 203.0.113.7");
	});
});

describe("lookup: the reply", () => {
	it("says an answer is truncated over udp and not over tcp, with every record both times", async () => {
		const api = await world({ answers: many(80) });
		const seen = [];
		for (const over of [{}, { dnssec: true }, { transport: "tcp" }, { transport: "tcp", dnssec: true }]) {
			const reply = await looked(api, over);
			seen.push([reply.truncated, reply.flags.includes("tc"), reply.answers.length, reply.size > 1232]);
		}
		expect(seen).toEqual([[true, true, 80, false], [true, true, 80, false], [false, false, 80, true], [false, false, 80, true]]);
	});

	it("is by the view that was named, and on the LAN by the client, or else by the view", async () => {
		const api = await world({ zones: ZONES });
		const seen = [];
		for (const over of [{ view: "lan" }, { view: "guest" }, { view: "lan", client: "10.0.11.50" }, { view: "guest", client: "10.0.10.50" }, { client: "10.0.11.50" }]) {
			const reply = await looked(api, { name: OWN, ...over });
			seen.push([reply.view, reply.lan, reply.recursion]);
		}
		expect(seen).toEqual([
			["lan", true, true],
			["guest", false, false],
			["lan", false, true],
			["guest", true, false],
			["guest", false, true]
		]);
	});

	it("keeps a private zone from a view that is outside", async () => {
		const api = await world({ zones: [hosted("secret.example.com.", { "h.secret.example.com.": host("10.0.10.21") }, { hidden: true })], resolver: false });
		const name = "h.secret.example.com.";
		expect((await looked(api, { name, view: "lan" })).answers).toHaveLength(1);
		expect((await looked(api, { name, view: "guest" })).answers).toEqual([]);
		expect((await looked(api, { name, client: "10.0.11.50" })).answers).toEqual([]);
	});

	it("without RD answers what a client without RD gets, and asks nobody", async () => {
		const api = await world({ zones: ZONES });
		await api.answer({ name: APP });
		for (const name of [OWN, APP, "other.example.net."]) {
			const packet = await api.answer({ name, rd: false, edns: edns() });
			expect(line(await looked(api, { name, recurse: false }))).toBe(short(packet));
		}
		expect(api.calls).toHaveLength(1);
	});

	it("gives the expired answer after a failure, as a client would get it, and nothing without a resolver", async () => {
		const api = await world({ answers: (q) => part({ answers: [recA(q.name, "203.0.113.7", 1)] }) });
		await api.answer({ name: APP });
		api.clock.advance(60_000);
		expect(line(await looked(api, {}, down))).toBe("0 [3] 203.0.113.7");
		const none = await env({ views: named(), resolver: false, answers: plain });
		expect(line(await looked(none))).toBe("2 [14]");
	});
});
