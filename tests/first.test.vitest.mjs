/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/first.test.vitest.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Since when a finding has been there (CLDMV/digby#18).
 */

import { describe, expect, it } from "vitest";

describe("the memory of first times", () => {
	it("gives the time a key was first asked for, and forgets what a list didn't ask for", async () => {
		const { createFirst } = await import("../src/lib/first.mjs");
		let at = 100;
		const first = createFirst({ now: () => at });
		const list = (...keys) => {
			const times = keys.map((key) => first.of(key));
			first.end();
			at += 100;
			return times;
		};
		expect(list("a", "b")).toEqual([100, 100]);
		expect(list("a")).toEqual([100]);
		expect(list("a", "b", "a")).toEqual([100, 300, 100]);
		expect(list()).toEqual([]);
		expect(list("a")).toEqual([500]);
	});
});
