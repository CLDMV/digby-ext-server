/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/upstream-activate.test.vitest.mjs
 *	@Date: 2026-12-25T20:04:17-08:00 (1798257857)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:04:17-08:00 (1798257857)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The server's activation and its way to the resolver (CLDMV/digby#16): made at the start, let go at the stop and at
 * a start that fails half way.
 */

import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ wire: null }));
vi.mock("@cldmv/rummage/runtime", () => ({
	self: {
		get wire() {
			return held.wire;
		},
		server: { status() {}, cache: { flush() {}, dump() {} } },
		host: {
			principal: { hold: (fn) => fn },
			records: { query: async () => [] },
			scheduler: { once: () => ({ cancel() {} }), every: () => ({ cancel() {} }) }
		}
	}
}));

const context = (register = () => {}) => ({
	storage: { settings: { get: async () => undefined, set: async () => undefined } },
	extId: "digby.server",
	commands: { register },
	events: { on: () => () => {} }
});

describe("the server's activation and the way to the resolver", () => {
	it("makes it at the start and lets go of it at the stop", async () => {
		held.wire = (await import("./helpers/codec.mjs")).wire;
		const { activate, deactivate } = await import("../src/api/server/server.mjs");
		const { peek } = await import("../src/lib/upstream.mjs");
		activate(context());
		const upstream = peek();
		expect(upstream).not.toBeNull();
		deactivate();
		expect(peek()).toBeNull();
		await expect(upstream.resolve({ name: "www.example.com.", type: 1, class: 1 }, {})).rejects.toMatchObject({ code: "unready" });
	});

	it("leaves none after a start that fails half way", async () => {
		held.wire = (await import("./helpers/codec.mjs")).wire;
		const { activate } = await import("../src/api/server/server.mjs");
		const { peek } = await import("../src/lib/upstream.mjs");
		expect(() =>
			activate(
				context(() => {
					throw new Error("the name is taken");
				})
			)
		).toThrow("the name is taken");
		expect(peek()).toBeNull();
	});
});
