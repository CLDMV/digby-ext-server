/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x5-above.test.vitest.mjs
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
 * @fileoverview X5 part A, E1 (CLDMV/digby#13, #16): a forward or stub route says whether what lies above it may be
 * asked for a signature chain.
 */

import { describe, expect, it, vi } from "vitest";

import { alias, cut, indexOf, part, record, recSig, routed, T } from "../helpers/s3-zones.mjs";
import { edns, env, hosted, lan, once, out, soaOf } from "../helpers/s7b-env.mjs";

/** The route of the call that one question from `source` makes. */
async function route(more, name, source = lan(), over = {}) {
	const api = await env(more);
	api.ask({ name, ...over }, source);
	expect(api.calls.length).toBe(1);
	return api.calls[0].options.route;
}
const above = async (zones, name, source = lan()) => (await route({ zones }, name, source))?.above;

describe("X5: route.above", () => {
	it("x5-above 1 a forward and a stub zone alone, public or private: signed", async () => {
		const zones = [routed("fwd.example.com.", "forward"), routed("stub.example.org.", "stub"), routed("pf.example.net.", "forward", { hidden: true }), routed("ps.example.edu.", "stub", { hidden: true })];
		const found = [];
		for (const zone of ["fwd.example.com.", "stub.example.org.", "pf.example.net.", "ps.example.edu."]) found.push(await above(zones, `h.${zone}`));
		expect(found).toEqual(["signed", "signed", "signed", "signed"]);
	});

	it("x5-above 2 below a zone of ours: none", async () => {
		expect([
			await above([hosted("example.com.", {}), routed("f.example.com.", "forward")], "h.f.example.com."),
			await above([routed("example.org.", "forward"), routed("s.example.org.", "stub")], "h.s.example.org."),
			await above([routed(".", "forward"), routed("f.example.net.", "forward")], "h.f.example.net.")
		]).toEqual(["none", "none", "none"]);
	});

	it("x5-above 3 below a hidden zone: none on the LAN, signed outside", async () => {
		const zones = [hosted("h.example.com.", {}, { hidden: true }), routed("f.h.example.com.", "forward")];
		expect([await above(zones, "x.f.h.example.com.", lan()), await above(zones, "x.f.h.example.com.", out())]).toEqual(["none", "signed"]);
	});

	it("x5-above 4 below a switched-off zone: signed, as if it were not there", async () => {
		const index = indexOf([routed("f.example.com.", "forward")], { disabled: [{ zone: "example.com.", hidden: false }] });
		expect((await route({ index }, "h.f.example.com.")).above).toBe("signed");
	});

	it("x5-above 5 test., local., home.arpa. and the root", async () => {
		const found = [];
		for (const [zone, name] of [["test.", "h.test."], ["local.", "h.local."], ["home.arpa.", "h.home.arpa."], [".", "example.net."]]) found.push(await above([routed(zone, "forward")], name));
		expect(found).toEqual(["none", "none", "signed", "none"]);
	});

	it("x5-above 6 a delegation has no above", async () => {
		const given = await route({ zones: [hosted("example.com.", { "sub.example.com.": cut("ns.example.net.") })] }, "h.sub.example.com.");
		expect([given.kind, "above" in given]).toEqual(["delegation", false]);
	});

	it("x5-above 7 a CNAME of a hosted zone into a forward zone: the route has above too", async () => {
		const zones = [hosted("example.com.", { "al.example.com.": alias("h.fwd.example.net.") }), routed("fwd.example.net.", "forward")];
		expect(await above(zones, "al.example.com.")).toBe("signed");
	});

	it("x5-above 8 the prepared route stays as it was, the id is the same and a second client joins", async () => {
		const api = await env({ zones: [routed("fwd.example.com.", "forward")] });
		const prepared = api.snap.zones.zones.get("fwd.example.com.").route;
		api.ask({ name: "h.fwd.example.com." }, lan(50));
		api.ask({ name: "h.fwd.example.com." }, lan(51));
		expect(api.calls.length).toBe(1);
		const given = api.calls[0].options.route;
		expect([given.above, given.id, given.to]).toEqual(["signed", prepared.id, prepared.to]);
		expect([Object.isFrozen(prepared), "above" in prepared]).toEqual([true, false]);
		await api.release();
		expect(api.channel.sent.length).toBe(2);
	});

	it("x5-above 9 what lies above is looked for when a call is made, not for an answer from the cache", async () => {
		const api = await env({ zones: [routed("fwd.example.com.", "forward")] });
		const get = vi.spyOn(api.snap.zones.zones, "get");
		const looked = [];
		for (let i = 0; i < 2; i++) {
			get.mockClear();
			await once(api, { name: "h.fwd.example.com." });
			looked.push(get.mock.calls.some(([zone]) => zone === "example.com."));
		}
		expect([looked, api.calls.length, api.calls[0].options.route.above]).toEqual([[true, false], 1, "signed"]);
	});

	it.each([
		["alone", [], "signed", null],
		["with a forward zone for the root", [routed(".", "forward")], "none", [".", "none"]]
	])("x5-above C10 DS with DO for a signed stub zone %s: both questions", async (name, more, first, second) => {
		const zone = "signed.example.com.";
		const signed = part({ authorities: [soaOf(zone), recSig(zone, T.SOA, zone)] });
		const answers = (question, options) => (options.route?.zone === zone ? signed : part({ answers: [record(zone, T.DS, { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array([1, 2]) })] }));
		const api = await env({ zones: [routed(zone, "stub"), ...more], answers });
		await once(api, { name: zone, type: T.DS, edns: edns({ dnssecOk: true }) });
		const routes = api.calls.map((call) => call.options.route);
		expect(routes.length).toBe(2);
		expect([routes[0].zone, routes[0].above]).toEqual([zone, first]);
		expect(routes[1] === null ? null : [routes[1].zone, routes[1].above]).toEqual(second);
	});
});
