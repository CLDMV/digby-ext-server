/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/clock.test.vitest.mjs
 *	@Date: 2026-12-22T23:00:06-08:00 (1798009206)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:06-08:00 (1798009206)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The fake clock's own test (CLDMV/digby#13 slice S4): timers fire in due order as time advances.
 */

import { describe, expect, it } from "vitest";
import { createClock } from "../helpers/clock.mjs";

describe("createClock (tests/helpers/clock.mjs)", () => {
	it("moves now and wall together", () => {
		const clock = createClock({ now: 10, wall: 1000 });
		clock.advance(2500);
		expect(clock.now()).toBe(2510);
		expect(clock.wall()).toBe(1002);
	});

	it("fires due timers in order, with now at each due time, and leaves later ones", () => {
		const clock = createClock({ now: 0 });
		const seen = [];
		clock.timers.set(() => seen.push(["c", clock.now()]), 300);
		clock.timers.set(() => seen.push(["a", clock.now()]), 100);
		clock.timers.set(() => seen.push(["b", clock.now()]), 200);
		clock.timers.set(() => seen.push(["late", clock.now()]), 900);
		clock.advance(500);
		expect(seen).toEqual([
			["a", 100],
			["b", 200],
			["c", 300]
		]);
		expect(clock.now()).toBe(500);
		expect(clock.pending()).toBe(1);
	});

	it("does not fire a cleared timer, and fires one set by a timer inside the same advance", () => {
		const clock = createClock({ now: 0 });
		const seen = [];
		const gone = clock.timers.set(() => seen.push("gone"), 50);
		clock.timers.clear(gone);
		clock.timers.set(() => clock.timers.set(() => seen.push("nested"), 100), 100);
		clock.advance(250);
		expect(seen).toEqual(["nested"]);
	});
});
