/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/upstream-all-166.test.vitest.mjs
 *	@Date: 2026-12-25T21:00:00-08:00 (1798261200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:00:00-08:00 (1798261200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview When the upstream says that everything kept of the resolver must go (CLDMV/digby#166): what the resolver says with
 * `all`, and every follow after the resolver has answered.
 */

import { describe, expect, it, vi } from "vitest";
import { createUpstream } from "../src/lib/upstream.mjs";

const LIST = [{ address: "10.0.10.53", port: 53 }];
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One resolver: `own` is the same function all its life. */
function resolver({ refuse = 0 } = {}) {
	const r = { followers: new Set(), followed: 0, ended: 0, refuse, answer: () => ({ answers: [] }) };
	const own = () => false;
	r.leaves = {
		resolve: async () => r.answer(),
		listeners: { set: async () => {}, own: () => own },
		trust: {
			follow: async (fn) => {
				if (r.refuse-- > 0) throw new Error("not yet");
				r.followed++;
				r.followers.add(fn);
				return () => {
					r.ended++;
					r.followers.delete(fn);
				};
			}
		}
	};
	r.tell = (names) => r.followers.forEach((fn) => fn({ names }));
	return r;
}

/** An upstream over `world.leaves`, which a row may change. */
function make(leaves) {
	const world = { leaves, time: 10_000, changed: [] };
	world.up = createUpstream({ reach: () => world.leaves, apart: (fn) => fn(), now: () => world.time, changed: (names, all) => world.changed.push([names, all]) });
	world.look = async () => {
		world.up.look();
		await settle();
	};
	return world;
}

describe("when everything has to go", () => {
	it("the first follow of a resolver that has answered nothing says only that the marked answers go", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		expect(world.changed).toEqual([[null, false]]);
	});

	it("passes on what the resolver says, with and without `all`", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		one.followers.forEach((fn) => fn({ names: [], all: true }));
		one.tell(["broken.example."]);
		expect(world.changed.slice(1)).toEqual([[[], true], [["broken.example."], false]]);
	});

	it("after an answer, a resolver that was started anew takes everything with it", async () => {
		const [one, two] = [resolver(), resolver()];
		one.answer = () => ({ rcode: 0 });
		const world = make(one.leaves);
		await world.up.resolve({}, {});
		await settle();
		world.leaves = two.leaves;
		await world.look();
		expect(world.changed.at(-1)).toEqual([null, true]);
	});

	it("says it too when the follow failed while the resolver was answering", async () => {
		const one = resolver({ refuse: 1 });
		one.answer = () => ({ rcode: 0 });
		const world = make(one.leaves);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await world.up.resolve({}, {});
		await settle();
		await world.look();
		expect(world.changed).toEqual([[null, true]]);
		warn.mockRestore();
	});
});
