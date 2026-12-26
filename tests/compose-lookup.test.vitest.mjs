/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-lookup.test.vitest.mjs
 *	@Date: 2026-12-25T20:32:50-08:00 (1798259570)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:32:50-08:00 (1798259570)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The command `server.lookup` on the composed server (CLDMV/digby#13, slice S10, section 12.3): the example, what is
 * refused, and what only an administrator is told.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { self } from "@cldmv/rummage/runtime";
import { ADMIN, ask, compose, PERSON, push, READER } from "./helpers/server-env.mjs";
import { container, zone } from "./helpers/snapshots.mjs";
import { example } from "./helpers/s3-example.mjs";

const LAN = Object.freeze({ view: "lan", recursion: true, internal: false, isLan: true });
const OUT = Object.freeze({ view: "guest", recursion: true, internal: false, isLan: false });
/** Clients of `10.0.11.x` are outside. */
const views = Object.freeze({
	version: 2,
	views: Object.freeze({ lan: Object.freeze({ recursion: true, internal: true }), guest: Object.freeze({ recursion: true, internal: false }) }),
	classify: (address) => (address.startsWith("10.0.11.") ? OUT : LAN)
});
const EXAMPLE = Object.freeze({ name: "www.example.com", type: "A", client: "10.0.10.50", listener: "lan" });
const APP = Object.freeze({ ...EXAMPLE, name: "www.example.net" });

let t;
beforeAll(async () => {
	t = await compose();
}, 300_000);
afterAll(() => t?.close());

const lookup = (args, who = ADMIN) => t.as(who).invoke("server.lookup", args);

/** The server's engine over a stand-in for the resolver. */
async function withResolver(resolve) {
	const { start } = await import("../src/lib/running.mjs");
	const { wire } = await import("../src/lib/engine/codec.mjs");
	return start({ wire: wire(), resolve });
}

describe("server.lookup", () => {
	it("is NOT_READY before the snapshots", async () => {
		await expect(lookup(EXAMPLE)).rejects.toMatchObject({ code: "NOT_READY" });
	});

	it("answers the example of the design", async () => {
		await push(t);
		await t.api.server.snapshot.set("views", views);
		const reply = await lookup(EXAMPLE);
		expect(reply).toEqual({
			question: { name: "www.example.com.", type: "A" },
			view: "lan",
			lan: true,
			recursion: true,
			rcode: "NOERROR",
			flags: ["qr", "aa", "rd", "ra"],
			answers: ["www.example.com. 3600 IN A 10.0.10.20"],
			authorities: [],
			additionals: [],
			source: "zone",
			zone: "example.com.",
			steps: [{ name: "www.example.com.", found: "data", zone: "example.com." }],
			error: null,
			size: 60,
			truncated: false,
			elapsed: expect.any(Number)
		});
	});

	it("tells anybody else neither where the answer came from nor how long it took", async () => {
		const reply = await lookup(EXAMPLE, PERSON);
		expect(reply.answers).toEqual(["www.example.com. 3600 IN A 10.0.10.20"]);
		expect([Object.hasOwn(reply, "source"), Object.hasOwn(reply, "elapsed")]).toEqual([false, false]);
		// another extension
		await expect(t.run(async () => self.server.lookup(EXAMPLE))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});

	it("refuses anybody but an administrator what our own zones don't answer, in the same words each time", async () => {
		const said = new Set();
		for (const over of [APP, { ...APP, recurse: false }, { ...APP, view: "guest" }, { ...EXAMPLE, name: "out.example.com" }, { ...EXAMPLE, name: "h.sub.example.com" }]) {
			said.add(await lookup(over, PERSON).then(() => `answered ${over.name}`, (err) => `${err.code} ${err.message}`));
		}
		expect([...said]).toEqual([expect.stringMatching(/^PERMISSION_DENIED [^.]*$/)]);
		// our own zones, through anybody's eyes
		expect((await lookup({ name: "www.example.com", type: "A", view: "guest" }, PERSON)).answers).toEqual(["www.example.com. 3600 IN A 10.0.10.20"]);
		// a caller can't grant it
		await expect(lookup({ ...APP, outside: true }, PERSON)).rejects.toMatchObject({ code: "BAD_REQUEST", field: "outside" });
		expect(Object.hasOwn(await lookup(EXAMPLE, READER), "source")).toBe(true);
	});

	it("refuses what it doesn't take, each with its field", async () => {
		const bad = async (over, code, field) => await expect(lookup({ ...EXAMPLE, ...over })).rejects.toMatchObject({ code, field });
		await bad({ name: "" }, "BAD_NAME", "name");
		await bad({ name: `${"a".repeat(64)}.example.com` }, "BAD_NAME", "name");
		await bad({ type: "NOPE" }, "BAD_TYPE", "type");
		await bad({ type: undefined }, "BAD_TYPE", "type");
		await bad({ type: "AXFR" }, "BAD_TYPE", "type");
		await bad({ type: "OPT" }, "BAD_TYPE", "type");
		await bad({ trace: true }, "BAD_REQUEST", "trace");
		await bad({ sizes: 1 }, "BAD_REQUEST", "sizes");
		await bad({ recurse: "yes" }, "BAD_REQUEST", "recurse");
		await bad({ dnssec: 1 }, "BAD_REQUEST", "dnssec");
		await bad({ transport: "tls" }, "BAD_REQUEST", "transport");
		await bad({ client: 7 }, "BAD_REQUEST", "client");
		await bad({ client: "nope" }, "BAD_REQUEST", "client");
		await bad({ client: undefined }, "BAD_REQUEST", "client");
		await bad({ view: "__proto__" }, "UNKNOWN_VIEW", "view");
	});

	it("gives SERVFAIL for a held zone, and keeps every TTL short for a zone switched off, to a client outside", async () => {
		await t.api.server.snapshot.zones.set(container({ version: 2, zones: [example(), zone({ name: "held.example.net." })], disabled: [{ zone: "off.example.com.", hidden: false }] }));
		await t.api.server.snapshot.zones.hold({ activation: "A", number: 1, zone: "held.example.net.", everyone: true });
		const outside = { type: "A", client: "10.0.11.50" };
		expect(await lookup({ ...outside, name: "h.held.example.net" })).toMatchObject({ rcode: "SERVFAIL", error: { code: 14 }, answers: [] });
		const off = await lookup({ ...outside, name: "x.off.example.com" });
		const ttls = [...off.answers, ...off.authorities].map((line) => Number(line.split(" ")[1]));
		expect(ttls.length).toBeGreaterThan(0);
		expect(Math.max(...ttls)).toBeLessThanOrEqual(60);
	});

	describe("a resolver that may send nothing", () => {
		let ahead = 0;
		let spy;
		afterEach(() => spy?.mockRestore());

		it("is READ_ONLY with the age of the expired answer, and anybody else is refused before that", async () => {
			const real = performance.now.bind(performance);
			spy = vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
			let may = true;
			const engine = await withResolver(async (question) => {
				if (!may) throw Object.assign(new Error("Nothing may be sent."), { code: "read-only" });
				return { rcode: 0, answers: [{ name: question.name, type: 1, class: 1, ttl: 1, data: { address: "10.0.10.9" } }], authorities: [], authenticated: false, next: null };
			});
			await ask(engine, { name: "www.example.net." });
			may = false;
			// three hours and the second the answer lived
			ahead = 10_801_500;
			await expect(lookup(APP)).rejects.toMatchObject({ code: "READ_ONLY", message: "Nothing may be sent. An answer that expired 3 hours ago is in the cache." });
			await expect(lookup(APP, READER)).rejects.toMatchObject({ code: "READ_ONLY", message: "Nothing may be sent. An answer that expired 3 hours ago is in the cache." });
			await expect(lookup(APP, PERSON)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		});
	});
});
