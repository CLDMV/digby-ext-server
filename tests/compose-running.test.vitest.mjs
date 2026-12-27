/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-running.test.vitest.mjs
 *	@Date: 2026-12-25T19:37:01-08:00 (1798256221)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:37:01-08:00 (1798256221)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The composed server with its engine (CLDMV/digby#13, slice S10): status, flush and dump, who may use them, and
 * what a disable and enable leaves.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { self } from "@cldmv/rummage/runtime";
import { ADMIN, ask, compose, engineOf, PERSON, push, READER } from "./helpers/server-env.mjs";
import { createResolver } from "./helpers/resolver.mjs";
import { classifier, container, zone } from "./helpers/snapshots.mjs";
import { example } from "./helpers/s3-example.mjs";

let t;
beforeAll(async () => {
	t = await compose();
}, 300_000);
afterAll(() => t?.close());

const flush = (who, what) => t.as(who).invoke("server.cache.flush", what);
const dump = (who) => t.as(who).invoke("server.cache.dump", {});

describe("status", () => {
	it("names each zone that is older, failed or held, and stays ready", async () => {
		await t.api.server.snapshot.set("views", classifier());
		await t.api.server.snapshot.zones.set(container({ zones: [example(), zone({ name: "held.example.net." })], failed: [{ zone: "lab.example.org.", hidden: false }], older: [{ zone: "example.com.", code: "APEX_NS_REQUIRED", message: "older", lan: true }] }));
		await t.api.server.snapshot.zones.hold({ activation: "A", number: 1, zone: "held.example.net.", everyone: true });
		const status = await t.status();
		expect(status).toMatchObject({ ready: true, resolver: false, listeners: [] });
		expect(status.snapshots.zones.failed).toEqual(["lab.example.org."]);
		expect(status.snapshots.zones.older).toEqual([expect.objectContaining({ zone: "example.com.", code: "APEX_NS_REQUIRED", lan: true })]);
		// an older version that only the LAN gets is refused to clients outside, so that zone is held too
		expect(status.snapshots.zones.held).toEqual(["example.com.", "held.example.net."]);
		expect(status.policy.source).toBe("default");
	});

	it("is the command server.stats", async () => {
		expect(await t.as(PERSON).invoke("server.stats")).toMatchObject({ resolver: false });
	});
});

describe("flush and dump", () => {
	it("are an administrator's, and a read-only one may only look", async () => {
		for (const who of [null, PERSON]) {
			await expect(flush(who)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
			await expect(dump(who)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		}
		await expect(flush(READER)).rejects.toMatchObject({ code: "read-only" });
		expect(await dump(READER)).toBeTruthy();
		expect(await flush(ADMIN)).toEqual({ removed: 0, displaced: 0 });
		expect(await dump(ADMIN)).toBeTruthy();
	});

	it("flush takes the place of a call that is under way, and its answer is not kept", async () => {
		await push(t);
		const { start } = await import("../src/lib/running.mjs");
		const { wire } = await import("../src/lib/engine/codec.mjs");
		const resolver = createResolver();
		const held = resolver.hold("www.example.net.");
		const engine = start({ wire: wire(), resolve: resolver.resolve });
		const asked = ask(engine, { name: "www.example.net." });
		await vi.waitFor(() => expect(resolver.calls).toHaveLength(1));
		expect(await flush(ADMIN)).toEqual({ removed: 0, displaced: 1 });
		held.release({ answers: [{ name: "www.example.net.", type: 1, class: 1, ttl: 300, data: { address: "10.0.10.9" } }] });
		await asked;
		expect((await dump(ADMIN)).entries).toEqual([]);
	});

	it("flush takes a name however it is written, and refuses one that is none", async () => {
		await push(t);
		const { start } = await import("../src/lib/running.mjs");
		const { wire } = await import("../src/lib/engine/codec.mjs");
		const resolver = createResolver();
		resolver.answer("www.example.net.", 1, { answers: [{ name: "www.example.net.", type: 1, class: 1, ttl: 300, data: { address: "10.0.10.9" } }] });
		await ask(start({ wire: wire(), resolve: resolver.resolve }), { name: "www.example.net." });
		for (const what of ["example.net", ["example.net"]]) await expect(flush(ADMIN, what)).rejects.toMatchObject({ code: "BAD_ARGUMENT", field: "what" });
		await expect(flush(ADMIN, { nmae: "www.example.net" })).rejects.toMatchObject({ code: "BAD_ARGUMENT", field: "nmae" });
		await expect(flush(ADMIN, { name: 5 })).rejects.toMatchObject({ code: "BAD_NAME", field: "name" });
		expect(await flush(ADMIN, { name: "WWW.Example.NET" })).toEqual({ removed: 1, displaced: 0 });
	});
});

describe("who else may call the leaves", () => {
	it("refuses another extension each of them", async () => {
		for (const call of [() => self.server.status(), () => self.server.cache.flush(), () => self.server.cache.dump(), () => self.server.names.kept({ name: "local" })]) {
			await expect(t.run(async () => call())).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		}
	});
});

describe("disable and enable", () => {
	it("leaves no engine in between and makes a new one, empty until pushed", async () => {
		await push(t);
		const before = await engineOf();
		const id = t.hostEvents.filter((e) => e.event === "ext:activated").map((e) => e.payload?.id).find((x) => /(^|\.)server$/.test(x ?? ""));
		expect((await t.setEnabled(id, false)).ok).toBe(true);
		expect(await engineOf()).toBeNull();
		expect(await ask(before)).toBeNull();
		expect((await t.setEnabled(id, true)).ok).toBe(true);
		const after = await engineOf();
		expect(after).not.toBeNull();
		expect(after).not.toBe(before);
		expect(after.status().ready).toBe(false);
	});
});
