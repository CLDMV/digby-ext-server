/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/activate-reader.test.vitest.mjs
 *	@Date: 2026-12-25T19:55:10-08:00 (1798257310)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:55:10-08:00 (1798257310)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A read of the policy record that ends after its activation has gone (CLDMV/digby#13, slice S10): it gives its policy
 * to nobody, not to the engine of the next activation. And an activation that fails half way: it leaves nothing running.
 */

import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ wire: null, rows: null, jobs: [], gone: [] }));
vi.mock("@cldmv/rummage/runtime", () => ({
	self: {
		get wire() {
			return held.wire;
		},
		server: { status() {}, cache: { flush() {}, dump() {} } },
		host: {
			records: { query: () => held.rows },
			scheduler: {
				once: (delay, run) => (held.jobs.push(run), { cancel: () => held.gone.push("once") }),
				every: () => ({ cancel: () => held.gone.push("every") })
			}
		}
	}
}));

const context = (register = () => {}) => ({
	storage: { settings: { get: async () => undefined, set: async () => undefined } },
	extId: "digby.server",
	commands: { register },
	events: { on: () => () => held.gone.push("listener") }
});

describe("a read that outlives its activation", () => {
	it("leaves the next engine's policy alone", async () => {
		held.wire = (await import("./helpers/codec.mjs")).wire;
		const { activate, deactivate } = await import("../src/api/server/server.mjs");
		const { running } = await import("../src/lib/running.mjs");
		const { ask } = await import("./helpers/server-env.mjs");
		const { setCurrent } = await import("../src/lib/state.mjs");
		const { classifier } = await import("./helpers/snapshots.mjs");
		const { indexOf } = await import("./helpers/s3-zones.mjs");
		const { example } = await import("./helpers/s3-example.mjs");

		let release;
		held.rows = new Promise((resolve) => (release = resolve));
		activate(context());
		const first = held.jobs[0]();
		deactivate();
		activate(context());
		release([{ edns: { size: 1400 } }]);
		await first;
		setCurrent("views", classifier());
		setCurrent("zones", indexOf([example()]));
		expect((await ask(running())).edns.udpSize).toBe(1232);
		deactivate();
	});
});

describe("an activation that fails half way", () => {
	it("leaves no engine, no reader, no listener and no job", async () => {
		held.wire = (await import("./helpers/codec.mjs")).wire;
		const { activate } = await import("../src/api/server/server.mjs");
		const { running } = await import("../src/lib/running.mjs");
		const { policyReader } = await import("../src/lib/policy-record.mjs");
		held.gone.length = 0;
		const refuse = () => {
			throw new Error("the name is taken");
		};
		expect(() => activate(context(refuse))).toThrow("the name is taken");
		expect([running(), policyReader(), held.gone.toSorted()]).toEqual([null, null, ["every", "listener", "once"]]);
	});
});
