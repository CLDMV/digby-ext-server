/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/activate-wire.test.vitest.mjs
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
 * @fileoverview activate() over a wire surface that is not whole (CLDMV/digby#13, row 10.8): it fails, names what is missing, and
 * leaves no engine.
 */

import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ wire: undefined }));
vi.mock("@cldmv/rummage/runtime", () => ({
	self: {
		get wire() {
			return held.wire;
		}
	}
}));

const context = () => ({
	storage: { settings: { get: async () => undefined, set: async () => undefined } },
	extId: "digby.server",
	commands: { register() {} },
	events: { on: () => () => {} }
});

describe("activate() over a wire surface that is not whole", () => {
	it("fails and names the leaf, with no engine left", async () => {
		const { wire } = await import("./helpers/codec.mjs");
		const { activate } = await import("../src/api/server/server.mjs");
		const { running } = await import("../src/lib/running.mjs");
		const { surfaceOf } = await import("./helpers/server-env.mjs");
		for (const [surface, named] of [
			[{}, /self\.wire\.decode/],
			[surfaceOf(wire, { decode: "text" }), /self\.wire\.decode/],
			[surfaceOf(wire, { encode: undefined }), /encode/]
		]) {
			held.wire = surface;
			expect(() => activate(context())).toThrow(named);
			expect(running()).toBeNull();
		}
	});
});
