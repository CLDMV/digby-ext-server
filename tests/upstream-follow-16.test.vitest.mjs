/**
 * @fileoverview The server follows the resolver's entries for single domains (CLDMV/digby#16), with stand-ins: once for each
 * resolver, again for one that was started anew, and with every follow it says that nobody can tell what changed before it.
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
	world.up = createUpstream({ reach: () => world.leaves, apart: (fn) => fn(), now: () => world.time, changed: (names) => world.changed.push(names) });
	world.look = async () => {
		world.up.look();
		await settle();
	};
	return world;
}

describe("following the resolver's entries", () => {
	it("follows once, says first that anything may have changed, then passes the names on", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		await world.look();
		one.tell(["broken.example."]);
		expect([one.followed, one.ended, world.changed]).toEqual([1, 0, [null, ["broken.example."]]]);
	});

	it("follows a resolver that was started anew, without any question", async () => {
		const [one, two] = [resolver(), resolver()];
		const world = make(one.leaves);
		await world.look();
		world.leaves = two.leaves;
		await world.look();
		expect([one.ended, two.followed, world.changed]).toEqual([1, 1, [null, null]]);
	});

	it("follows again when the same `own` comes with other leaves", async () => {
		const [one, two] = [resolver(), resolver()];
		two.leaves.listeners = one.leaves.listeners;
		const world = make(one.leaves);
		await world.look();
		world.leaves = two.leaves;
		await world.look();
		expect([one.ended, two.followed, world.changed]).toEqual([1, 1, [null, null]]);
	});

	it("ends it when the resolver is gone, and follows the same one anew when it is back", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.look();
		world.leaves = undefined;
		await world.look();
		expect(one.followers.size).toBe(0);
		world.leaves = one.leaves;
		await world.look();
		expect([one.followed, one.followers.size, world.changed]).toEqual([2, 1, [null, null]]);
	});

	it("tries again at the next look when following failed, and says nothing changed before it follows", async () => {
		const one = resolver({ refuse: 1 });
		const world = make(one.leaves);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await world.look();
		expect([one.followed, world.changed, warn.mock.calls.length]).toEqual([0, [], 1]);
		await world.look();
		expect([one.followed, world.changed]).toEqual([1, [null]]);
		warn.mockRestore();
	});

	it("follows again when the same leaves come with another `own`", async () => {
		const [one, two] = [resolver(), resolver()];
		const world = make(one.leaves);
		await world.look();
		one.leaves.listeners = two.leaves.listeners;
		await world.look();
		expect([one.followed, one.ended, world.changed]).toEqual([2, 1, [null, null]]);
	});

	it("is not followed anew after an unready, however often, and nothing is dropped for it", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.up.listeners(LIST);
		await settle();
		one.answer = () => {
			throw Object.assign(new Error("no listeners"), { code: "unready" });
		};
		for (let i = 0; i < 3; i++) {
			world.time += 2000;
			await expect(world.up.resolve({}, {})).rejects.toMatchObject({ code: "unready" });
			await settle();
		}
		expect([one.followed, one.ended, world.changed]).toEqual([1, 0, [null]]);
	});

	it("ends it on stop, follows no more, and passes nothing on", async () => {
		const one = resolver();
		const world = make(one.leaves);
		await world.up.listeners(LIST);
		await settle();
		const [told] = one.followers;
		world.up.stop();
		await world.look();
		told({ names: ["broken.example."] });
		expect([one.followed, one.followers.size, world.changed]).toEqual([1, 0, [null]]);
	});

	it("works with a resolver that can't be followed", async () => {
		const one = resolver();
		delete one.leaves.trust;
		const world = make(one.leaves);
		await world.look();
		const resolve = vi.spyOn(one, "answer");
		expect(await world.up.resolve({}, {})).toEqual({ answers: [] });
		expect([resolve.mock.calls.length, world.changed]).toEqual([1, []]);
	});
});
