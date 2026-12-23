/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/resolver-helper.test.vitest.mjs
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
 * @fileoverview The resolver stand-in (CLDMV/digby#13, section 3.5): its rules, the CNAME walk with `stop`, the name
 * servers it asks `address` about, and the record it keeps of every call and every name it would have sent.
 */

import { describe, expect, it } from "vitest";
import { CLASS, TYPE, a } from "../helpers/reply-fixtures.mjs";
import { createResolver } from "../helpers/resolver.mjs";

const question = (name, type = TYPE.A) => ({ name, type, class: CLASS.IN });
const options = (over = {}) => ({ view: "lan", route: null, dnssec: { wanted: false, unchecked: false }, stop: () => false, address: () => null, isolated: false, signal: new AbortController().signal, ...over });
const cname = (name, target) => ({ name, type: TYPE.CNAME, class: CLASS.IN, ttl: 60, data: { target } });

describe("the resolver stand-in", () => {
	it("answers a rule in full and writes the call down", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, { answers: [a("www.example.net.", "10.0.10.7")] });
		const opts = options();
		const answer = await resolver.resolve(question("www.example.net."), opts);
		expect(answer).toEqual({ rcode: 0, answers: [a("www.example.net.", "10.0.10.7")], authorities: [], authenticated: false, next: null });
		expect(resolver.calls).toHaveLength(1);
		expect(resolver.calls[0]).toMatchObject({ question: question("www.example.net."), options: opts, route: null, view: "lan", isolated: false });
		expect(resolver.sent).toEqual(["www.example.net."]);
	});

	it("rejects a question with no rule, with a code", async () => {
		const resolver = createResolver();
		await expect(resolver.resolve(question("none.example.net."), options())).rejects.toMatchObject({ code: "no-rule" });
	});

	it("fail rejects with a code and a message, and null takes the rule away", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, {});
		resolver.fail("www.example.net.", "read-only", "port 53 only");
		await expect(resolver.resolve(question("www.example.net."), options())).rejects.toMatchObject({ code: "read-only", message: "port 53 only" });
		resolver.fail("www.example.net.", null);
		await expect(resolver.resolve(question("www.example.net."), options())).resolves.toMatchObject({ rcode: 0 });
	});

	it("hold keeps calls pending until released, with the given answer or the rule", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, { answers: [a("www.example.net.", "10.0.10.7")] });
		const held = resolver.hold("www.example.net.");
		const first = resolver.resolve(question("www.example.net."), options());
		const second = resolver.resolve(question("www.example.net."), options());
		expect(held.count()).toBe(2);
		held.release({ rcode: 3 });
		expect(await first).toMatchObject({ rcode: 3 });
		expect(await second).toMatchObject({ rcode: 3 });
		const again = resolver.hold("www.example.net.");
		const third = resolver.resolve(question("www.example.net."), options());
		again.release();
		expect((await third).answers).toHaveLength(1);
		const failing = resolver.hold("www.example.net.");
		const fourth = resolver.resolve(question("www.example.net."), options());
		failing.fail("timeout");
		await expect(fourth).rejects.toMatchObject({ code: "timeout" });
	});

	it("a held call rejects with `aborted` when its signal is aborted", async () => {
		const resolver = createResolver();
		resolver.hold("www.example.net.");
		const controller = new AbortController();
		const pending = resolver.resolve(question("www.example.net."), options({ signal: controller.signal }));
		controller.abort();
		await expect(pending).rejects.toMatchObject({ code: "aborted" });
	});

	it("a held call released without an answer and no rule rejects", async () => {
		const resolver = createResolver();
		const held = resolver.hold("www.example.net.");
		const pending = resolver.resolve(question("www.example.net."), options());
		held.release();
		await expect(pending).rejects.toMatchObject({ code: "no-rule" });
	});

	it("follows CNAMEs among its own answers, asking stop for each target first", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, { answers: [cname("www.example.net.", "Host.Example.NET.")] });
		resolver.answer("host.example.net.", TYPE.A, { answers: [a("host.example.net.", "10.0.10.7")] });
		const answer = await resolver.resolve(question("www.example.net."), options());
		expect(answer.answers.map((record) => record.type)).toEqual([TYPE.CNAME, TYPE.A]);
		expect(resolver.stops).toEqual([{ name: "host.example.net.", answer: false }]);
		expect(resolver.sent).toEqual(["www.example.net.", "host.example.net."]);
	});

	it("cuts the chain at the first target stop says yes to, with next set and nothing else", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, { answers: [cname("www.example.net.", "a.example.net."), cname("a.example.net.", "b.lan.example.com.")], authorities: [a("x.", "10.0.10.1")], authenticated: true });
		resolver.answer("a.example.net.", TYPE.A, {});
		const answer = await resolver.resolve(question("www.example.net."), options({ stop: (name) => name === "b.lan.example.com." }));
		expect(answer).toEqual({ rcode: 0, answers: [cname("www.example.net.", "a.example.net."), cname("a.example.net.", "b.lan.example.com.")], authorities: [], authenticated: false, next: "b.lan.example.com." });
		expect(resolver.stops.map((stop) => stop.answer)).toEqual([false, true]);
	});

	it("follows no CNAME for a CNAME or ANY question, and calls stop for none", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.CNAME, { answers: [cname("www.example.net.", "host.example.net.")] });
		resolver.answer("www.example.net.", TYPE.ANY, { answers: [cname("www.example.net.", "host.example.net.")] });
		await resolver.resolve(question("www.example.net.", TYPE.CNAME), options());
		await resolver.resolve(question("www.example.net.", TYPE.ANY), options());
		expect(resolver.stops).toEqual([]);
	});

	it("asks address about each name server it has a rule for, with from as the call's route or the given one", async () => {
		const resolver = createResolver();
		resolver.answer("www.example.net.", TYPE.A, {});
		resolver.answer("other.example.net.", TYPE.A, {});
		const route = { kind: "stub", id: "z#1", zone: "z.example.net.", to: ["10.0.10.53:53"] };
		resolver.server("ns1.example.org.");
		resolver.server("ns2.example.org.", { from: null });
		resolver.server("ns3.example.org.", { name: "other.example.net." });
		await resolver.resolve(question("www.example.net."), options({ route, address: () => null }));
		expect(resolver.lookups).toEqual([
			{ host: "ns1.example.org.", from: route, answer: null },
			{ host: "ns2.example.org.", from: null, answer: null }
		]);
		expect(resolver.sent).toEqual(["www.example.net.", "ns1.example.org.", "ns2.example.org."]);
		await resolver.resolve(question("other.example.net."), options({ address: () => ({ addresses: ["10.0.10.53"] }) }));
		expect(resolver.lookups.slice(2).map((look) => look.host)).toEqual(["ns1.example.org.", "ns2.example.org.", "ns3.example.org."]);
		expect(resolver.sent).not.toContain("ns3.example.org.");
	});
});
