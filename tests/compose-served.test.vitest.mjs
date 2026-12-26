/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-served.test.vitest.mjs
 *	@Date: 2026-12-25T22:29:21-08:00 (1798266561)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:29:21-08:00 (1798266561)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `server.snapshot.served` (CLDMV/digby#159), composed: the version of the views classifier the server
 * answers with, and who may ask. That views is let in is views' own composed suite.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { self } from "@cldmv/rummage/runtime";

let t;
beforeAll(async () => {
	t = await composeTestHost({ ext: new URL("..", import.meta.url), store: null, app: "digby" });
}, 300_000);
afterAll(() => t?.close());

const snapshot = (version) => Object.freeze({ classify: () => null, version });

describe("server.snapshot.served (CLDMV/digby#159)", () => {
	it("says null before a push, then the version of the newest one", async () => {
		expect(await t.api.server.snapshot.served()).toEqual({ views: null });
		await t.api.server.snapshot.set("views", snapshot(4));
		expect(await t.api.server.snapshot.served()).toEqual({ views: 4 });
		await t.api.server.snapshot.set("views", snapshot(7));
		expect(await t.api.server.snapshot.served()).toEqual({ views: 7 });
	});

	it("answers when there is no running engine", async () => {
		const { stop, running } = await import("../src/lib/running.mjs");
		await t.api.server.snapshot.set("views", snapshot(8));
		stop();
		expect(running()).toBeNull();
		expect(await t.api.server.snapshot.served()).toEqual({ views: 8 });
	});

	it("another composed extension is PERMISSION_DENIED", async () => {
		await expect(t.run(() => self.server.snapshot.served())).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});
});
