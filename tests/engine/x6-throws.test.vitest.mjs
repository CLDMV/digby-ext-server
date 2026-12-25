/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x6-throws.test.vitest.mjs
 *	@Date: 2026-12-25T15:10:57-08:00 (1798240257)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:10:57-08:00 (1798240257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row Z9 of early refresh (CLDMV/digby#112), in the engine: a throw from anything a refresh goes through costs
 * one fault and nothing else. The question that set it off has its reply.
 */

import { describe, expect, it, vi } from "vitest";

import { make } from "../helpers/x6-env.mjs";

const broken = vi.hoisted(() => ({ refresh: false, hit: false }));

vi.mock("../../src/lib/engine/miss.mjs", async (original) => {
	const real = await original();
	return {
		...real,
		createMiss(options) {
			const misses = real.createMiss(options);
			return {
				...misses,
				refresh(args) {
					if (broken.refresh) throw new Error("boom");
					return misses.refresh(args);
				}
			};
		}
	};
});

vi.mock("../../src/lib/engine/cache.mjs", async (original) => {
	const real = await original();
	return {
		...real,
		createCache(options) {
			const cache = real.createCache(options);
			return {
				...cache,
				hit(...args) {
					if (broken.hit) throw new Error("boom");
					return cache.hit(...args);
				}
			};
		}
	};
});

describe("Z9 a throw on the way to a refresh", () => {
	for (const where of ["refresh", "hit"]) {
		it(`from ${where}: the reply is sent and one fault is counted`, async () => {
			broken.refresh = broken.hit = false;
			const api = await make();
			await api.fill();
			for (const at of [10, 20]) {
				api.to(at);
				api.hit();
			}
			api.to(95);
			broken[where] = true;
			expect(api.hit()).toBe("10.0.20.1");
			expect(api.replies().length).toBe(4);
			expect(api.counters().fault).toBe(1);
			broken[where] = false;
		});
	}
});
