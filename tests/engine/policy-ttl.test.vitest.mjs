/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/policy-ttl.test.vitest.mjs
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
 * @fileoverview `cache.ttl.min` against `cache.ttl.max` (CLDMV/digby#13 slice S4, fix round 1, section 11.1).
 */

import { describe, expect, it } from "vitest";
import { readPolicy } from "../../src/lib/engine/policy.mjs";

const failure = (value) => {
	try {
		readPolicy(value);
	} catch (error) {
		return error;
	}
	return null;
};

describe("cache.ttl.min and cache.ttl.max", () => {
	it("refuses min above max, naming cache.ttl.min", () => {
		for (const ttl of [{ min: 3600, max: 60 }, { min: 61, max: 60 }]) {
			const error = failure({ cache: { ttl } });
			expect(error, JSON.stringify(ttl)).toBeInstanceOf(Error);
			expect(error.code).toBe("BAD_POLICY");
			expect(error.field).toBe("cache.ttl.min");
		}
	});

	it("takes min equal to max, and min below max", () => {
		expect(readPolicy({ cache: { ttl: { min: 60, max: 60 } } }).cache.ttl).toEqual({ min: 60, max: 60 });
		expect(readPolicy({ cache: { ttl: { min: 59, max: 60 } } }).cache.ttl).toEqual({ min: 59, max: 60 });
	});

	it("checks one given bound against the default of the other, which no allowed value breaks", () => {
		// The ranges (min up to 3600, max from 60) keep a lone bound clear of the default on the other side (0 and 604,800).
		expect(readPolicy({ cache: { ttl: { min: 3600 } } }).cache.ttl).toEqual({ min: 3600, max: 604800 });
		expect(readPolicy({ cache: { ttl: { max: 60 } } }).cache.ttl).toEqual({ min: 0, max: 60 });
	});
});
