/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-snapshot.test.vitest.mjs
 *	@Date: 2026-12-01T03:24:06-08:00 (1796124246)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The S1 composed suite (§17.10): `self.server.snapshot.set(kind, snapshot)` — the leaf the
 * compiled views classifier arrives through (CLDMV/digby#63). At host standing through `t.api`: set and replace,
 * `{ ok: true, version }`, the BAD_KIND and BAD_SNAPSHOT refusals, and the pointer cleared at activate. The deny
 * path through `t.run` (the harness's probe package, third-party at ext.testing.probe, deny policy like any
 * consumer): a caller that is not the granted views extension gets PERMISSION_DENIED. The ALLOW path — the
 * `callers` binding actually admitting views — is views' own composed suites (§17.4): no suite composes a
 * stand-in under @cldmv/digby-ext-views or @cldmv/digby-ext-server.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { self } from "@cldmv/rummage/runtime";

let t;
beforeAll(async () => {
	// store: null — the pointer is module state, not storage; app: "digby" places the first-party packages at the
	// app root (server at `server`), the shape the digby app's own rummage.config composes.
	t = await composeTestHost({ ext: new URL("..", import.meta.url), store: null, app: "digby" });
}, 300_000);
afterAll(() => t?.close());

/** A valid classifier snapshot: frozen, with a classify function, an integer version (§12.1). */
const snapshot = (version = 1) => Object.freeze({ classify: () => null, version });

/**
 * Call the leaf and answer the error it refuses with, whatever way the composed boundary throws it — a sync leaf's
 * throw lands as a synchronous throw on the proxy, an async one as a rejected promise; the tests are about the
 * refusal, not the delivery.
 * @param {Function} call
 * @returns {Promise<unknown>} the thrown error, or null when the call resolved
 */
const refused = async (call) => Promise.resolve().then(call).then(() => null, (err) => err);

describe("server.snapshot.set (CLDMV/digby#63)", () => {
	it("stores a valid snapshot and answers { ok: true, version }", async () => {
		expect(await t.api.server.snapshot.set("views", snapshot(1))).toEqual({ ok: true, version: 1 });
		const { current } = await import("../src/lib/state.mjs");
		expect(current("views")?.version).toBe(1);
	});

	it("a second set replaces the pointer — the newest snapshot is current", async () => {
		const first = snapshot(1);
		const second = snapshot(2);
		await t.api.server.snapshot.set("views", first);
		expect(await t.api.server.snapshot.set("views", second)).toEqual({ ok: true, version: 2 });
		const { current } = await import("../src/lib/state.mjs");
		expect(current("views")).toBe(second); // the pointer IS the newest frozen snapshot
	});

	it("kind other than \"views\" refuses BAD_KIND on the kind field", async () => {
		const err = await refused(() => t.api.server.snapshot.set("zones", snapshot()));
		expect(err?.code).toBe("BAD_KIND");
		expect(err?.field).toBe("kind");
	});

	it("a snapshot that is not frozen refuses BAD_SNAPSHOT on the snapshot field", async () => {
		const err = await refused(() => t.api.server.snapshot.set("views", { classify: () => null, version: 1 }));
		expect(err?.code).toBe("BAD_SNAPSHOT");
		expect(err?.field).toBe("snapshot");
	});

	it("a snapshot without a classify function refuses BAD_SNAPSHOT", async () => {
		const err = await refused(() => t.api.server.snapshot.set("views", Object.freeze({ version: 1 })));
		expect(err?.code).toBe("BAD_SNAPSHOT");
		expect(err?.field).toBe("snapshot");
	});

	it("a snapshot whose version is not an integer refuses BAD_SNAPSHOT", async () => {
		for (const bad of [Object.freeze({ classify: () => null, version: "1" }), Object.freeze({ classify: () => null, version: 1.5 })]) {
			const err = await refused(() => t.api.server.snapshot.set("views", bad));
			expect(err?.code).toBe("BAD_SNAPSHOT");
			expect(err?.field).toBe("snapshot");
		}
	});

	it("the pointer is cleared at activate — a re-enabled server starts empty", async () => {
		await t.api.server.snapshot.set("views", snapshot(3));
		// The ext-host's id for this package, from its own activation events: match the server's own id — the slug
		// ends in ".server" (or is bare "server") — so another composed package can never be cycled by mistake.
		const id = t.hostEvents.filter((e) => e.event === "ext:activated").map((e) => e.payload?.id).find((x) => /(^|\.)server$/.test(x ?? ""));
		expect(id, "the ext-host activated this package under an id").toBeTruthy();
		// Off and on the way the extensions manager does it: the real activate() runs again, with its real context.
		const off = await t.setEnabled(id, false);
		const on = await t.setEnabled(id, true);
		expect({ off: off.ok, on: on.ok }, `the disable/enable cycle ran (off: ${JSON.stringify(off)}, on: ${JSON.stringify(on)})`).toEqual({ off: true, on: true });
		const { current } = await import("../src/lib/state.mjs");
		expect(current("views")).toBeNull();
	});

	it("another composed extension calling the leaf is PERMISSION_DENIED — the grant is views' alone (§17.4)", async () => {
		await expect(t.run(() => self.server.snapshot.set("views", snapshot(9)))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});
});
