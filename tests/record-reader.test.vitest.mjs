/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/record-reader.test.vitest.mjs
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
 * @fileoverview The one reader of a stored record (CLDMV/digby#13, slice S10): read when marked, one read at a time, keep what was
 * applied on a failure, try again after 5 s, one warning for each cause.
 */

import { describe, expect, it } from "vitest";

const STEP = 250;

/** A reader over rows the test may change, with a clock it moves. */
async function make({ rows = [], read = (found) => found } = {}) {
	const { createRecordReader } = await import("../src/lib/record-reader.mjs");
	const box = { rows, failure: null, queries: 0, applied: [], warnings: [], now: 1000, gate: null };
	const reader = createRecordReader({
		query: async () => {
			box.queries++;
			const answer = box.rows;
			const failure = box.failure;
			if (box.gate !== null) await box.gate;
			if (failure !== null) throw failure;
			return answer;
		},
		read,
		apply: (value) => box.applied.push(value),
		now: () => box.now,
		warn: (line) => box.warnings.push(line)
	});
	/** The job, run every 250 ms for so long. */
	box.turns = async (ms) => {
		for (let passed = 0; passed < ms; passed += STEP) {
			await reader.run();
			box.now += STEP;
		}
	};
	return { reader, box };
}

const failure = (code, field) => Object.assign(new Error(`${code} ${field}`), { code, field });

describe("createRecordReader", () => {
	it("reads at the first turn and then only when it is marked", async () => {
		const { reader, box } = await make({ rows: ["a"] });
		await box.turns(20_000);
		expect([box.queries, box.applied]).toEqual([1, [["a"]]]);
		box.rows = ["b"];
		reader.mark();
		await box.turns(20_000);
		expect([box.queries, box.applied]).toEqual([2, [["a"], ["b"]]]);
		expect(reader.state()).toEqual({ error: null, current: true });
	});

	it("tries again 5 s after a failure and warns once for it", async () => {
		const { reader, box } = await make();
		box.failure = failure("NO_STORE", "record");
		await box.turns(20_000);
		expect([box.queries, box.warnings.length, box.applied]).toEqual([4, 1, []]);
		expect(reader.state()).toEqual({ error: { code: "NO_STORE", field: "record" }, current: false });
	});

	it("waits the whole 5 s, and a mark reads at once", async () => {
		const { reader, box } = await make();
		box.failure = failure("NO_STORE", "record");
		await reader.run();
		box.now += 4999;
		await reader.run();
		expect(box.queries).toBe(1);
		box.now += 1;
		await reader.run();
		expect(box.queries).toBe(2);
		reader.mark();
		await reader.run();
		expect(box.queries).toBe(3);
	});

	it("keeps what was applied, warns for another cause, and again for one that came back", async () => {
		const { reader, box } = await make({ rows: ["a"] });
		await reader.run();
		for (const [code, field] of [["ONE", "x"], ["ONE", "y"], ["ONE", "y"]]) {
			box.failure = failure(code, field);
			reader.mark();
			await reader.run();
		}
		expect([box.applied, box.warnings.length]).toEqual([[["a"]], 2]);
		box.failure = null;
		reader.mark();
		await reader.run();
		expect(reader.state()).toEqual({ error: null, current: true });
		box.failure = failure("ONE", "y");
		reader.mark();
		await reader.run();
		expect(box.warnings.length).toBe(3);
	});

	it("a read that refuses the rows keeps what was applied", async () => {
		const { reader, box } = await make({
			rows: ["good"],
			read: (rows) => {
				if (rows[0] !== "good") throw failure("BAD", "rows");
				return rows[0];
			}
		});
		await reader.run();
		box.rows = ["bad"];
		reader.mark();
		await reader.run();
		expect([box.applied, reader.state().error]).toEqual([["good"], { code: "BAD", field: "rows" }]);
	});

	it("an error without a code is told apart by its text", async () => {
		const { reader, box } = await make();
		for (const text of ["one", "one", "two"]) {
			box.failure = new Error(text);
			reader.mark();
			await reader.run();
		}
		expect(box.warnings.length).toBe(2);
		expect(reader.state()).toEqual({ error: { code: "UNKNOWN", field: null }, current: false });
	});

	it("is current only when the last read worked and none is due or under way", async () => {
		const { reader, box } = await make({ rows: ["a"] });
		const seen = [reader.state().current];
		let open;
		box.gate = new Promise((resolve) => (open = resolve));
		const first = reader.run();
		seen.push(reader.state().current);
		open();
		box.gate = null;
		await first;
		seen.push(reader.state().current);
		reader.mark();
		seen.push(reader.state().current);
		await reader.run();
		seen.push(reader.state().current);
		expect(seen).toEqual([false, false, true, false, true]);
	});

	it("reads once at a time, and a mark during a read counts for the next turn", async () => {
		const { reader, box } = await make({ rows: ["a"] });
		let open;
		box.gate = new Promise((resolve) => (open = resolve));
		const first = reader.run();
		box.rows = ["b"];
		reader.mark();
		const second = reader.run();
		expect(box.queries).toBe(1);
		open();
		box.gate = null;
		await Promise.all([first, second]);
		expect(box.applied).toEqual([["a"]]);
		await reader.run();
		expect(box.applied).toEqual([["a"], ["b"]]);
	});
});
