/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/policy-record.test.vitest.mjs
 *	@Date: 2026-12-25T19:37:01-08:00 (1798256221)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:37:01-08:00 (1798256221)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The policy record as a value (CLDMV/digby#13, slice S10): what is taken out of a row, and what the reader of it
 * applies and says.
 */

import { describe, expect, it } from "vitest";

const load = () => import("../src/lib/policy-record.mjs");

/** A reader over rows the test may change. */
async function make(rows) {
	const { createPolicyReader } = await load();
	const box = { rows, applied: [], warnings: [], now: 1000 };
	const reader = createPolicyReader({
		query: async () => box.rows,
		apply: (value) => box.applied.push(value),
		now: () => box.now,
		warn: (line) => box.warnings.push(line)
	});
	box.turn = async () => {
		reader.mark();
		await reader.run();
	};
	return { reader, box };
}

describe("policyOf", () => {
	it("takes the sections of the row and no default", async () => {
		const { policyOf } = await load();
		expect(policyOf({ id: "x", key: "default", rowVersion: 3, edns: { size: 1400 } })).toEqual({ edns: { size: 1400 } });
		expect(policyOf({})).toEqual({});
	});

	it("refuses what the policy refuses, with its field", async () => {
		const { policyOf } = await load();
		for (const [row, field] of [
			[{ rrl: { rate: -1 } }, "rrl.rate"],
			[{ rrl: { speed: 1 } }, "rrl.speed"],
			[{ edns: 5 }, "edns"]
		]) {
			expect(() => policyOf(row)).toThrow(expect.objectContaining({ code: "BAD_POLICY", field }));
		}
	});
});

describe("createPolicyReader", () => {
	it("applies the record's sections, and the defaults where there is none", async () => {
		const { reader, box } = await make([]);
		expect(reader.state()).toEqual({ source: "default", error: null, current: false });
		await box.turn();
		expect(reader.state()).toEqual({ source: "default", error: null, current: true });
		box.rows = [{ id: "x", key: "default", rrl: { rate: 5 } }];
		await box.turn();
		expect(reader.state()).toEqual({ source: "record", error: null, current: true });
		box.rows = [];
		await box.turn();
		expect(reader.state()).toEqual({ source: "default", error: null, current: true });
		expect(box.applied).toEqual([{}, { rrl: { rate: 5 } }, {}]);
	});

	it("a stored record that no longer passes leaves the last one applied and names the field", async () => {
		const { reader, box } = await make([{ rrl: { rate: 5 } }]);
		await box.turn();
		box.rows = [{ rrl: { speed: 1 } }];
		await box.turn();
		expect(box.applied).toEqual([{ rrl: { rate: 5 } }]);
		expect(reader.state()).toEqual({ source: "record", error: { code: "BAD_POLICY", field: "rrl.speed" }, current: false });
		expect(box.warnings).toEqual([expect.stringContaining("server-policy")]);
	});
});
