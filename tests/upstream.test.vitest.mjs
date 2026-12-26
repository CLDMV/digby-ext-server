/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/upstream.test.vitest.mjs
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
 * @fileoverview The server's way to the resolver alone, with stand-ins (CLDMV/digby#16): what it passes through, what a resolver
 * that isn't there gives, how the listeners get there, and that nothing is looked up for each packet.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const load = () => import("../src/lib/upstream.mjs");

const QUESTION = Object.freeze({ name: "www.example.com.", type: 1, class: 1 });
const PACKET = new Uint8Array(12);
const FROM = Object.freeze({ address: "10.0.10.50" });
const LIST = [{ address: "10.0.10.53", port: 53 }];

afterEach(() => vi.restoreAllMocks());

/** A resolver's leaves: what reached it, and what the row has it say. */
function standIn() {
	const s = { asked: [], told: [], said: false, answer: () => ({ answers: [] }) };
	s.leaves = {
		resolve: async (question, options) => {
			s.asked.push([question, options]);
			return s.answer();
		},
		listeners: {
			set: async ({ listeners }) => {
				s.told.push(listeners);
			},
			own: () => () => s.said
		}
	};
	return s;
}

/** An upstream over `reach`, which a row may change, with a clock of its own. */
async function make(leaves) {
	const { createUpstream } = await load();
	const world = { leaves, reached: 0, time: 10_000 };
	world.reach = () => world.leaves;
	world.up = createUpstream({
		reach: () => (world.reached++, world.reach()),
		apart: (fn) => fn(),
		now: () => world.time
	});
	return world;
}

const unready = () => {
	throw Object.assign(new Error("no resolver"), { code: "unready" });
};

describe("upstream", () => {
	it("U1: passes the question and the options through as they are, and the answer back", async () => {
		const s = standIn();
		const answer = { answers: [] };
		s.answer = () => answer;
		const { up } = await make(s.leaves);
		const options = { lan: true, deadline: 1 };
		expect(await up.resolve(QUESTION, options)).toBe(answer);
		expect(s.asked[0][0]).toBe(QUESTION);
		expect(s.asked[0][1]).toBe(options);
	});

	it("U2: a resolver that isn't there, or whose leaf is gone or refused, is unready, in the promise", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const world = await make(undefined);
		const cases = [
			() => (world.leaves = undefined),
			() => (world.leaves = { listeners: {} }),
			() => (world.reach = () => {
				throw new Error("no such leaf");
			})
		];
		for (const set of cases) {
			set();
			const out = world.up.resolve(QUESTION, {});
			expect(out).toBeInstanceOf(Promise);
			await expect(out).rejects.toMatchObject({ code: "unready" });
		}
		expect(warn).toHaveBeenCalledTimes(1);

		// refused: once for the cause, not for each question
		const s = standIn();
		const refused = Object.assign(new Error("refused"), { code: "PERMISSION_DENIED" });
		s.answer = () => {
			throw refused;
		};
		const other = await make(s.leaves);
		for (let i = 0; i < 2; i++) await expect(other.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready", cause: refused });
		expect(warn).toHaveBeenCalledTimes(2);

		// gone between two questions
		const gone = standIn();
		const third = await make(gone.leaves);
		await third.up.resolve(QUESTION, {});
		gone.answer = () => {
			third.leaves = undefined;
			throw new TypeError("not a function");
		};
		await expect(third.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready", cause: expect.any(TypeError) });

		// replaced between two questions: the old leaf throws, and there are new ones
		const was = standIn();
		const fourth = await make(was.leaves);
		await fourth.up.resolve(QUESTION, {});
		was.answer = () => {
			fourth.leaves = standIn().leaves;
			throw new TypeError("not a function");
		};
		await expect(fourth.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
	});

	it("U3: hands on every rejection of the resolver as the object it was", async () => {
		const s = standIn();
		const { up } = await make(s.leaves);
		const codes = ["busy", "loop", "timeout", "unreachable", "bogus", "unready", "failed", "limit", "address"];
		const errors = codes.map((code) => Object.assign(new Error(code), { code, reason: "listeners", zone: "example.com.", unchecked: true }));
		// a fault inside a resolver that is still there is its own too
		errors.push(new TypeError("inside"), new Error("no code"));
		for (const error of errors) {
			s.answer = () => {
				throw error;
			};
			await expect(up.resolve(QUESTION, {})).rejects.toBe(error);
		}
	});

	it("U4: listeners given before the resolver is there are told with the first unready, once", async () => {
		const s = standIn();
		const world = await make(undefined);
		await world.up.listeners(LIST);
		world.leaves = s.leaves;
		s.answer = () => (s.told.length === 0 ? unready() : { answers: [] });
		await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(s.told).toEqual([LIST]);
		expect(await world.up.resolve(QUESTION, {})).toEqual({ answers: [] });
		expect(s.told).toHaveLength(1);
		// and again after a later start of it
		world.time += 5000;
		s.answer = unready;
		await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(s.told).toHaveLength(2);
	});

	it("U5: tells the listeners at most once a second however many questions are unready", async () => {
		const s = standIn();
		const world = await make(s.leaves);
		await world.up.listeners(LIST);
		s.told.length = 0;
		s.answer = unready;
		for (let i = 0; i < 100; i++) await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(s.told).toHaveLength(1);
		world.time += 1001;
		await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(s.told).toHaveLength(2);
	});

	it("U6: after a restart the next question and the next packet go to the new leaves", async () => {
		const old = standIn();
		const fresh = standIn();
		const world = await make(old.leaves);
		expect(world.up.own(PACKET, FROM)).toBe(false);
		world.leaves = fresh.leaves;
		old.answer = unready;
		fresh.said = true;
		await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(world.up.own(PACKET, FROM)).toBe(true);
		await world.up.resolve(QUESTION, {});
		expect([old.asked.length, fresh.asked.length]).toEqual([1, 1]);

		// a restart that no question has met: new listeners go to the new leaves, and its packets are known from then on
		const third = standIn();
		third.said = "back";
		world.leaves = third.leaves;
		await world.up.listeners(LIST);
		expect([third.told, fresh.told]).toEqual([[LIST], []]);
		expect(world.up.own(PACKET, FROM)).toBe("back");
	});

	it("U7: own gives what the resolver's function says, at once, and false when there is none", async () => {
		const s = standIn();
		const world = await make(s.leaves);
		for (const said of [true, "back", false]) {
			s.said = said;
			expect(world.up.own(PACKET, FROM)).toBe(said);
		}
		const refused = standIn();
		refused.leaves.listeners.own = () => {
			throw Object.assign(new Error("refused"), { code: "PERMISSION_DENIED" });
		};
		expect((await make(refused.leaves)).up.own(PACKET, FROM)).toBe(false);
		const none = await make(undefined);
		expect(none.up.own(PACKET, FROM)).toBe(false);
	});

	it("U8: looks the resolver up once for many packets, there or not", async () => {
		for (const leaves of [standIn().leaves, undefined]) {
			const world = await make(leaves);
			for (let i = 0; i < 10_000; i++) world.up.own(PACKET, FROM);
			expect(world.reached).toBe(1);
		}
	});

	it("U9: stop hands an empty list once when listeners were told, and nothing after it goes through", async () => {
		const told = standIn();
		const a = await make(told.leaves);
		await a.up.listeners(LIST);
		a.up.stop();
		a.up.stop();
		expect(told.told).toEqual([LIST, []]);
		await expect(a.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		told.said = true;
		expect(a.up.own(PACKET, FROM)).toBe(false);
		await a.up.listeners(LIST);
		expect(told.told).toHaveLength(2);

		const untold = standIn();
		(await make(untold.leaves)).up.stop();
		expect(untold.told).toEqual([]);

		const failing = standIn();
		failing.leaves.listeners.set = async () => unready();
		const c = await make(failing.leaves);
		await expect(c.up.listeners(LIST)).resolves.toBeUndefined();
		expect(() => c.up.stop()).not.toThrow();
		await new Promise((resolve) => setImmediate(resolve));
	});

	it("U10: keeps the list as it was when it was given", async () => {
		const s = standIn();
		const world = await make(undefined);
		const list = [{ address: "10.0.10.53", port: 53 }];
		await world.up.listeners(list);
		list[0].port = 5353;
		list.push({ address: "10.0.10.54", port: 53 });
		world.leaves = s.leaves;
		s.answer = unready;
		await expect(world.up.resolve(QUESTION, {})).rejects.toMatchObject({ code: "unready" });
		expect(s.told).toEqual([LIST]);
	});

	it("U11: says whether a resolver is there now", async () => {
		const world = await make(undefined);
		expect(world.up.there()).toBe(false);
		world.leaves = standIn().leaves;
		expect(world.up.there()).toBe(true);
		world.leaves = undefined;
		expect(world.up.there()).toBe(false);
		world.leaves = standIn().leaves;
		world.up.stop();
		expect(world.up.there()).toBe(false);
	});
});
