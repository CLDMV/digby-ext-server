/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/zones-leaves.test.vitest.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The composed side of the zones leaves (CLDMV/digby#13 slice S1): `self.server.snapshot.zones.set`, `.hold` and `.release` at
 * host standing through `t.api` (rows 1.4, 1.5, 1.9, 1.21, 1.27, and the clear at activate), and the deny path through `t.run` (rows 1.8,
 * 1.22): a caller that isn't the granted zones extension gets PERMISSION_DENIED. The allow path is zones' own composed suite.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { self } from "@cldmv/rummage/runtime";
import { clear, inspect } from "../../src/lib/holds.mjs";
import { clearPointers, current } from "../../src/lib/state.mjs";
import { container, zone } from "../helpers/snapshots.mjs";

let t;
beforeAll(async () => {
	t = await composeTestHost({ ext: new URL("../..", import.meta.url), store: null, app: "digby" });
}, 300_000);
afterAll(() => t?.close());
beforeEach(() => {
	clear();
	clearPointers();
});

const LAN = "lan.example.com.";

/** The error a call is refused with, however the composed boundary throws it. */
const refused = async (call) => Promise.resolve().then(call).then(
	() => null,
	(err) => err
);

describe("server.snapshot.zones.set (rows 1.4, 1.5, 1.9)", () => {
	it("stores a valid container and answers { ok, version, zones } (row 1.4)", async () => {
		const made = container({ zones: [zone({ name: "example.com." }), zone({ name: LAN })], version: 12 });
		expect(await t.api.server.snapshot.zones.set(made)).toEqual({ ok: true, version: 12, zones: 2 });
		const index = current("zones");
		expect(index.version).toBe(12);
		expect([...index.zones.keys()].sort()).toEqual(["example.com.", LAN]);
	});

	it("refuses a bad container with BAD_SNAPSHOT and keeps the previous index (row 1.5)", async () => {
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: "example.com." })], version: 1 }));
		const before = current("zones");
		await t.api.server.snapshot.zones.hold({ zone: "example.com.", activation: "A", number: 1, everyone: false });
		const held = current("zones");
		const strict = inspect().strict;
		const err = await refused(() => t.api.server.snapshot.zones.set(Object.freeze({ ...container({ zones: [zone({ name: "example.com." })], settled: [1] }), failed: undefined })));
		expect(err?.code).toBe("BAD_SNAPSHOT");
		expect(err?.field).toBe("snapshot");
		expect(current("zones")).toBe(held);
		expect(current("zones")).not.toBe(before);
		expect(inspect().holds).toHaveLength(1);
		expect(inspect().strict).toBe(strict);
	});

	it("names the zone in the refusal", async () => {
		const bad = Object.freeze({ ...container({ zones: [zone({ name: "example.com." })] }), zones: Object.freeze({ "example.com.": Object.freeze({ ...zone({ name: "example.com." }), kind: "alias" }) }) });
		const err = await refused(() => t.api.server.snapshot.zones.set(bad));
		expect(err?.message).toContain("example.com.");
	});

	it("leaves snapshot.set refusing \"zones\" with BAD_KIND (row 1.9)", async () => {
		const err = await refused(() => t.api.server.snapshot.set("zones", Object.freeze({ classify: () => null, version: 1 })));
		expect(err?.code).toBe("BAD_KIND");
	});
});

describe("server.snapshot.zones.hold and release (rows 1.21, 1.27)", () => {
	it("holds, answers { ok: true }, and releases, also when it is gone already", async () => {
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: LAN })] }));
		expect(await t.api.server.snapshot.zones.hold({ zone: LAN, activation: "A", number: 7, everyone: true })).toEqual({ ok: true });
		expect(current("zones").zones.get(LAN).held).toBe("all");
		expect(await t.api.server.snapshot.zones.release({ activation: "A", number: 7 })).toEqual({ ok: true });
		expect(current("zones").zones.get(LAN).held).toBeNull();
		expect(await t.api.server.snapshot.zones.release({ activation: "A", number: 7 })).toEqual({ ok: true });
	});

	it("a push that names the hold ends it, one that doesn't leaves it (row 1.21)", async () => {
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: LAN })] }));
		await t.api.server.snapshot.zones.hold({ zone: LAN, activation: "A", number: 1, everyone: false });
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: LAN })], version: 2 }));
		expect(current("zones").zones.get(LAN).held).toBe("outside");
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: LAN })], version: 3, settled: [1] }));
		expect(current("zones").zones.get(LAN).held).toBeNull();
	});

	it("turns a refusal into an answer with code and field (row 1.27)", async () => {
		const bad = await refused(() => t.api.server.snapshot.zones.hold({ zone: "LAN.example.com.", activation: "A", number: 1, everyone: false }));
		expect(bad).toMatchObject({ code: "BAD_HOLD", field: "zone", answer: true });
		await t.api.server.snapshot.zones.release({ activation: "A", number: 2 });
		const ended = await refused(() => t.api.server.snapshot.zones.hold({ zone: LAN, activation: "A", number: 2, everyone: false }));
		expect(ended).toMatchObject({ code: "HOLD_ENDED", field: "number", answer: true });
		const release = await refused(() => t.api.server.snapshot.zones.release({ activation: "", number: 1 }));
		expect(release).toMatchObject({ code: "BAD_HOLD", field: "activation" });
	});
});

describe("the grant (rows 1.8, 1.22)", () => {
	it("refuses another extension calling snapshot.zones.set with PERMISSION_DENIED (row 1.8)", async () => {
		await expect(t.run(() => self.server.snapshot.zones.set(container({ zones: [zone({ name: "example.com." })] })))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		expect(current("zones")).toBeNull();
	});

	it("refuses another extension calling hold and release with PERMISSION_DENIED (row 1.22)", async () => {
		await expect(t.run(() => self.server.snapshot.zones.hold({ zone: LAN, activation: "A", number: 1, everyone: true }))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		await expect(t.run(() => self.server.snapshot.zones.release({ activation: "A", number: 1 }))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		expect(inspect().holds).toEqual([]);
	});
});

describe("activate clears the holds (row 1.29)", () => {
	it("a disable and enable empties the holds, the remembered releases and the accepted push", async () => {
		await t.api.server.snapshot.zones.set(container({ zones: [zone({ name: LAN })] }));
		await t.api.server.snapshot.zones.hold({ zone: LAN, activation: "A", number: 1, everyone: false });
		await t.api.server.snapshot.zones.release({ activation: "A", number: 9 });
		const base = inspect().strict;
		const id = t.hostEvents.filter((e) => e.event === "ext:activated").map((e) => e.payload?.id).find((x) => /(^|\.)server$/.test(x ?? ""));
		expect(id, "the ext-host activated this package under an id").toBeTruthy();
		const off = await t.setEnabled(id, false);
		const on = await t.setEnabled(id, true);
		expect({ off: off.ok, on: on.ok }).toEqual({ off: true, on: true });
		expect(inspect()).toEqual({ holds: [], remembered: [], pushed: null, strict: base });
		expect(current("zones")).toBeNull();
	});
});
