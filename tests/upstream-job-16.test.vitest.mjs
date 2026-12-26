/**
 * @fileoverview The server's job looks for the resolver (CLDMV/digby#16), so that one that was started anew is followed also when
 * no question goes to it: the activation with a stand-in for the host, whose jobs the row runs itself.
 */

import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ wire: null, resolver: undefined, jobs: [] }));
vi.mock("@cldmv/rummage/runtime", () => ({
	self: {
		get wire() {
			return held.wire;
		},
		get resolver() {
			return held.resolver;
		},
		server: { status() {}, cache: { flush() {}, dump() {} } },
		host: {
			principal: { hold: (fn) => fn },
			records: { query: async () => [] },
			scheduler: {
				once: () => ({ cancel() {} }),
				every: (ms, run) => (held.jobs.push(run), { cancel() {} })
			}
		}
	}
}));

const context = () => ({
	storage: { settings: { get: async () => undefined, set: async () => undefined } },
	extId: "digby.server",
	commands: { register() {} },
	events: { on: () => () => {} }
});

/** A resolver that only counts who follows it. */
function resolver() {
	const r = { followed: 0 };
	const own = () => false;
	r.leaves = {
		resolve: async () => ({ answers: [] }),
		listeners: { set: async () => {}, own: () => own },
		trust: {
			follow: async () => {
				r.followed++;
				return () => {};
			}
		}
	};
	return r;
}

describe("the server's job and the resolver", () => {
	it("follows a resolver that comes, and one that was started anew, without any question", async () => {
		held.wire = (await import("./helpers/codec.mjs")).wire;
		const { activate, deactivate } = await import("../src/api/server/server.mjs");
		activate(context());
		const turn = async () => {
			for (const run of held.jobs) await run();
		};
		const [one, two] = [resolver(), resolver()];
		held.resolver = one.leaves;
		await turn();
		await turn();
		held.resolver = two.leaves;
		await turn();
		deactivate();
		expect([one.followed, two.followed]).toEqual([1, 1]);
	});
});
