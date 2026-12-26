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
 * `all`, and what the server gives a resolver it follows anew, so that this can say it.
 */

import { describe, expect, it, vi } from "vitest";
import { createUpstream } from "../src/lib/upstream.mjs";

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** One resolver: `own` is the same function all its life. */
function resolver({ refuse = 0 } = {}) {
	const r = { followers: new Set(), since: [], followed: 0, ended: 0, refuse, answer: () => ({ answers: [] }) };
	const own = () => false;
	r.leaves = {
		resolve: async () => r.answer(),
		listeners: { set: async () => {}, own: () => own },
		trust: {
			follow: async (fn, since) => {
				r.since.push(since);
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
	r.tell = (names, basis) => r.followers.forEach((fn) => fn({ names }, basis));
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
	it("the first follow says that nothing is kept, and only the marked answers go", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		expect([one.since, world.changed]).toEqual([[null], [[null, false]]]);
	});

	it("passes on what the resolver says, with and without `all`", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		one.followers.forEach((fn) => fn({ names: [], all: true }));
		one.tell(["broken.example."]);
		expect(world.changed.slice(1)).toEqual([[[], true], [["broken.example."], false]]);
	});

	it("gives a resolver that was started anew what the one before said last, and drops what it says", async () => {
		const [one, two] = [resolver(), resolver()];
		const world = make(one.leaves);
		await world.look();
		one.tell([], "first");
		one.tell(["broken.example."], "second");
		await world.up.resolve({}, {});
		world.leaves = two.leaves;
		await world.look();
		expect([two.since, world.changed]).toEqual([["second"], [[null, false], [["broken.example."], false], [null, false]]]);
		two.followers.forEach((fn) => fn({ names: [], all: true }, "third"));
		expect(world.changed.at(-1)).toEqual([[], true]);
	});

	it("drops nothing when it is only told what the answers rest on", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		one.tell([], "first");
		expect(world.changed).toEqual([[null, false]]);
	});

	it("takes the names of a late word of the resolver before, but not what its answers rest on", async () => {
		const [one, two, three] = [resolver(), resolver(), resolver()];
		const world = make(one.leaves);
		await world.look();
		const [late] = one.followers;
		world.leaves = two.leaves;
		await world.look();
		two.tell([], "second");
		late({ names: ["broken.example."] }, "first");
		world.leaves = three.leaves;
		await world.look();
		expect(three.since).toEqual(["second"]);
		expect(world.changed).toContainEqual([["broken.example."], false]);
	});

	it("says that nobody knows after an answer of a resolver that never said it", async () => {
		const [one, two] = [resolver(), resolver()];
		const world = make(one.leaves);
		await world.look();
		await world.up.resolve({}, {});
		world.leaves = two.leaves;
		await world.look();
		expect(two.since).toEqual([""]);
	});

	it("says so too after an answer while following failed, and not without one", async () => {
		const one = resolver({ refuse: 2 });
		const world = make(one.leaves);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await world.look();
		await world.look();
		await world.up.resolve({}, {});
		await world.look();
		expect(one.since).toEqual([null, null, ""]);
		warn.mockRestore();
	});
});
