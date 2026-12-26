/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/findings.test.vitest.mjs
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
 * @fileoverview What the server tells the health page (CLDMV/digby#18, F1 part A): the policy and the strangers, put into
 * words. The files under test are loaded in each row, so each row fails by itself where they aren't.
 */

import { describe, expect, it } from "vitest";
import { CASES, DAMAGED, GOOD, stranger, UNREAD } from "./helpers/finding-cases.mjs";
import { broken } from "./helpers/health-entry.mjs";

const T0 = Date.UTC(2026, 0, 1);

/** A list as the leaf makes it, over one memory and a clock a row moves. */
async function server() {
	const { findingsOf } = await import("../src/lib/findings.mjs");
	const { createFirst } = await import("../src/lib/first.mjs");
	const clock = { at: T0 };
	const first = createFirst({ now: () => clock.at });
	return { clock, list: (policy = GOOD, strangers = []) => findingsOf({ policy, strangers, first }) };
}

describe("server.findings, the words", () => {
	it("A1: nothing wrong is an empty list, a new one each time", async () => {
		const { list } = await server();
		const [one, two] = [list(), list()];
		expect([one, two, one === two]).toEqual([[], [], false]);
	});

	it("A2: a damaged record with its field, one that can't be read, and nothing once it is good", async () => {
		const { list } = await server();
		const base = { code: "server.policy", subject: "policy", weight: "risk", since: new Date(T0).toISOString(), link: "server" };
		expect(list(DAMAGED)).toStrictEqual([{ ...base, reason: "damaged", values: { field: "rrl.rate" } }]);
		expect(list(UNREAD)).toStrictEqual([{ ...base, reason: "unread", values: {} }]);
		expect(list(GOOD)).toEqual([]);
	});

	it("A3: keeps its `since` while it lasts, and gets a new one when it comes back", async () => {
		const { list, clock } = await server();
		const seen = [];
		for (const minutes of [0, 30, 60]) {
			clock.at = T0 + minutes * 60_000;
			const [found] = list(DAMAGED);
			seen.push([found.subject, found.since]);
		}
		expect(seen).toEqual(Array(3).fill(["policy", new Date(T0).toISOString()]));
		list(GOOD);
		clock.at = T0 + 7_200_000;
		expect(list(DAMAGED)[0].since).toBe(new Date(T0 + 7_200_000).toISOString());
	});

	it("A4: one finding for an address on two listeners, with the sum, the earliest time and `outside`", async () => {
		const { list } = await server();
		const rows = [
			stranger({ reason: "recursion", asked: 70, since: 1_798_250_900 }),
			stranger({ listener: "tailnet", asked: 5, refused: true, since: 1_798_250_100 }),
			stranger({ address: "10.0.10.2", reason: "recursion", listener: null })
		];
		const found = list(GOOD, rows);
		expect(found.map(({ subject, weight, reason, values }) => [subject, weight, reason, values])).toEqual([
			["10.0.10.1", "outage", "outside", { address: "10.0.10.1", listeners: ["lan", "tailnet"], asked: 75 }],
			["10.0.10.2", "outage", "recursion", { address: "10.0.10.2", listeners: [], asked: 60 }]
		]);
		expect(found[0].since).toBe(new Date(1_798_250_100_000).toISOString());
	});

	it("A5: reads a stranger's time as seconds", async () => {
		const { list } = await server();
		expect(list(GOOD, [stranger()])[0].since).toBe("2026-12-25T21:13:20.000Z");
	});

	it("A6: gives nothing that health would drop", async () => {
		const { list } = await server();
		const found = CASES.flatMap(({ policy, strangers }) => list(policy, strangers));
		expect([found.length, found.flatMap(broken)]).toEqual([CASES.length, []]);
	});
});
