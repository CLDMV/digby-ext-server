/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/policy.test.vitest.mjs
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
 * @fileoverview The policy object (CLDMV/digby#13 slice S4, rows 4.12 and 4.13).
 */

import { describe, expect, it } from "vitest";
import { defaults, readPolicy } from "../../src/lib/engine/policy.mjs";

const MIB = 1024 * 1024;

/** Every numeric key of section 11.1: `[path, default, min, max]`. */
const NUMBERS = [
	["edns.size", 1232, 512, 4096],
	["rrl.rate", 20, 0, 10000],
	["rrl.window", 15, 1, 3600],
	["rrl.slip", 2, 0, 10],
	["tcp.idle", 10000, 1000, 120000],
	["tcp.pipeline", 64, 1, 1000],
	["tcp.limit.source", 50, 1, 10000],
	["tcp.limit.total", 500, 1, 10000],
	["cache.size", 64 * MIB, MIB, 1024 * MIB],
	["cache.ttl.min", 0, 0, 3600],
	["cache.ttl.max", 604800, 60, 604800],
	["cache.negative.max", 10800, 0, 86400],
	["cache.failure", 5, 1, 300],
	["stale.window", 86400, 0, 259200],
	["stale.wait", 1800, 0, 10000],
	["stale.retry", 30000, 1000, 300000],
	["pending.total", 2000, 1, 20000],
	["pending.client", 100, 1, 2000],
	["pending.internal", 1000, 1, 20000],
	["pending.deadline", 4000, 500, 10000]
];
const BOOLEANS = ["any.minimal", "cookie.enabled", "stale.enabled"];

/** `nest("rrl.rate", 5)` is `{ rrl: { rate: 5 } }`. */
const nest = (path, value) => path.split(".").reduceRight((inner, name) => ({ [name]: inner }), value);
const failure = (value) => {
	try {
		readPolicy(value);
	} catch (error) {
		return error;
	}
	return null;
};
const isDeepFrozen = (value) =>
	Object.isFrozen(value) && Object.values(value).every((inner) => inner === null || typeof inner !== "object" || isDeepFrozen(inner));

describe("an empty policy (row 4.13)", () => {
	it("is the defaults, frozen all the way down", () => {
		for (const given of [{}, undefined, null]) {
			const policy = readPolicy(given);
			expect(policy).toEqual(defaults);
			expect(isDeepFrozen(policy)).toBe(true);
		}
		expect(isDeepFrozen(defaults)).toBe(true);
	});

	it("holds the values of section 11.1", () => {
		expect(defaults).toEqual({
			edns: { size: 1232 },
			any: { minimal: true },
			cookie: { enabled: true },
			rrl: { rate: 20, window: 15, slip: 2, exempt: [] },
			tcp: { idle: 10000, pipeline: 64, limit: { source: 50, total: 500 } },
			cache: { size: 64 * MIB, ttl: { min: 0, max: 604800 }, negative: { max: 10800 }, failure: 5 },
			stale: { enabled: true, window: 86400, wait: 1800, retry: 30000 },
			prefetch: { enabled: true },
			pending: { total: 2000, client: 100, internal: 1000, deadline: 4000 }
		});
	});

	it("returns a new object each time, not the defaults themselves", () => {
		const policy = readPolicy({});
		expect(policy).not.toBe(defaults);
		expect(policy.rrl).not.toBe(defaults.rrl);
	});
});

describe("a policy with keys (row 4.12)", () => {
	for (const [path, fallback, min, max] of NUMBERS) {
		it(`${path}: takes ${min} and ${max}, refuses below, above and the wrong type`, () => {
			expect(readPolicy(nest(path, min))).toBeTruthy();
			expect(readPolicy(nest(path, max))).toBeTruthy();
			expect(fallback).toBeGreaterThanOrEqual(min);
			expect(fallback).toBeLessThanOrEqual(max);
			for (const wrong of [min - 1, max + 1, "5", 1.5, NaN, Infinity, null, true, [], {}]) {
				const error = failure(nest(path, wrong));
				expect(error, `${path} = ${String(wrong)}`).toBeInstanceOf(Error);
				expect(error.code).toBe("BAD_POLICY");
				expect(error.field).toBe(path);
			}
		});

		it(`${path}: the given value replaces only its own key`, () => {
			const policy = readPolicy(nest(path, min));
			const read = (object) => path.split(".").reduce((inner, name) => inner[name], object);
			expect(read(policy)).toBe(min);
			expect(NUMBERS.filter(([other]) => other !== path).every(([other, value]) => other.split(".").reduce((inner, name) => inner[name], policy) === value)).toBe(true);
		});
	}

	for (const path of BOOLEANS) {
		it(`${path}: takes true and false, refuses anything else`, () => {
			expect(readPolicy(nest(path, false))).toBeTruthy();
			expect(readPolicy(nest(path, true))).toBeTruthy();
			for (const wrong of ["true", 1, 0, null, [], {}]) {
				const error = failure(nest(path, wrong));
				expect(error, `${path} = ${String(wrong)}`).toBeInstanceOf(Error);
				expect(error.code).toBe("BAD_POLICY");
				expect(error.field).toBe(path);
			}
		});
	}

	it("refuses an unknown key, at the top and inside a section, naming it", () => {
		expect(failure({ bogus: 1 }).field).toBe("bogus");
		expect(failure({ rrl: { bogus: 1 } }).field).toBe("rrl.bogus");
		expect(failure({ tcp: { limit: { bogus: 1 } } }).field).toBe("tcp.limit.bogus");
		expect(failure({ rrl: { rate: 5, bogus: 1 } }).code).toBe("BAD_POLICY");
		expect(failure({ constructor: 1 }).field).toBe("constructor");
		expect(failure(JSON.parse('{"__proto__": {"x": 1}}')).field).toBe("__proto__");
	});

	it("refuses a key whose name holds a dot, so it cannot slip past as a nested one", () => {
		expect(failure({ "rrl.rate": 5 }).field).toBe("rrl.rate");
		expect(failure({ tcp: { "limit.source": 0 } }).field).toBe("tcp.limit.source");
	});

	it("refuses a section that is not an object, and a leaf given as an object", () => {
		expect(failure({ rrl: 5 }).field).toBe("rrl");
		expect(failure({ tcp: { limit: [] } }).field).toBe("tcp.limit");
		expect(failure({ rrl: null }).field).toBe("rrl");
		expect(failure({ tcp: { limit: 5 } }).field).toBe("tcp.limit");
	});

	it("refuses a policy that is not an object", () => {
		for (const wrong of ["policy", 5, true, [], [{}]]) {
			const error = failure(wrong);
			expect(error.code).toBe("BAD_POLICY");
			expect(error.field).toBe("policy");
		}
	});

	it("keeps several given keys together", () => {
		const policy = readPolicy({ rrl: { rate: 7 }, cache: { ttl: { max: 120 } }, cookie: { enabled: false } });
		expect(policy.rrl.rate).toBe(7);
		expect(policy.rrl.slip).toBe(2);
		expect(policy.cache.ttl).toEqual({ min: 0, max: 120 });
		expect(policy.cookie.enabled).toBe(false);
		expect(policy.any.minimal).toBe(true);
	});

	it("has a plain Error with the code and field, and a message naming the field", () => {
		const error = failure({ rrl: { rate: -1 } });
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toContain("rrl.rate");
		expect(Object.keys(error).sort()).toEqual(["code", "field"]);
	});
});

describe("rrl.exempt", () => {
	it("takes addresses and networks of both families, and keeps a copy", () => {
		const given = ["10.0.10.0/24", "203.0.113.9", "2001:db8::/32", "::ffff:10.0.10.5"];
		const policy = readPolicy({ rrl: { exempt: given } });
		expect(policy.rrl.exempt).toEqual(given);
		given.push("10.9.9.9");
		expect(policy.rrl.exempt.length).toBe(4);
		expect(Object.isFrozen(policy.rrl.exempt)).toBe(true);
		expect(defaults.rrl.exempt).toEqual([]);
	});

	it("takes 256 entries and refuses 257", () => {
		const entries = Array.from({ length: 257 }, (_, i) => `10.0.${i >> 8}.${i & 255}`);
		expect(readPolicy({ rrl: { exempt: entries.slice(0, 256) } }).rrl.exempt.length).toBe(256);
		const error = failure({ rrl: { exempt: entries } });
		expect(error.code).toBe("BAD_POLICY");
		expect(error.field).toBe("rrl.exempt");
	});

	it("refuses a value that is not a list, and an entry that is not a network, naming the entry", () => {
		expect(failure({ rrl: { exempt: "10.0.10.0/24" } }).field).toBe("rrl.exempt");
		expect(failure({ rrl: { exempt: {} } }).field).toBe("rrl.exempt");
		expect(failure({ rrl: { exempt: ["10.0.10.0/24", "nope"] } }).field).toBe("rrl.exempt.1");
		expect(failure({ rrl: { exempt: ["10.0.10.0/33"] } }).field).toBe("rrl.exempt.0");
		expect(failure({ rrl: { exempt: [5] } }).field).toBe("rrl.exempt.0");
		// eslint-disable-next-line no-sparse-arrays
		expect(failure({ rrl: { exempt: ["10.0.10.0/24", , "10.0.11.0/24"] } }).field).toBe("rrl.exempt.1");
	});
});
