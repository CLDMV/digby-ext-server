/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/holds-pairs.test.vitest.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview When a hold raises `strict` (CLDMV/digby#13, sections 4.3 and 4.7): every pair of holds on one name, and the cases
 * with more than two holds or more than one zone. The rule: a hold raises `strict` unless a hold at least as strict is open on that
 * name already, or the index holds the zone that strictly by itself.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { clear, place, release, settle } from "../../src/lib/holds.mjs";
import { clearPointers, current } from "../../src/lib/state.mjs";
import { container, zone } from "../helpers/snapshots.mjs";

const PARENT = "example.com.";
const LAN = "lan.example.com.";

let version = 0;

beforeEach(() => {
	clear();
	clearPointers();
	version = 0;
});

/** Push a set with the parent and, unless `there` is false, the zone. */
const push = (there, args = {}) => {
	const zones = there ? [zone({ name: PARENT }), zone({ name: LAN })] : [zone({ name: PARENT })];
	const made = container({ zones, version: ++version, ...args });
	settle({ activation: made.activation, settled: made.settled, index: buildIndex(made) });
};
const hold = (number, everyone, over = {}) => place({ zone: LAN, activation: "A", number, everyone, ...over });
/** By how much `strict` goes up in `call`. When it doesn't, the index must stay the same object. */
const rise = (call) => {
	const before = current("zones");
	call();
	const after = current("zones");
	if (after.strict === before.strict) expect(after).toBe(before);
	return after.strict - before.strict;
};

/** Whether the zone is in the index at the first hold, and at the second. */
const PLACES = [
	["the zone stays", true, true],
	["the zone leaves after the first hold", true, false],
	["the zone is away all the time", false, false],
	["the zone comes back after the first hold", false, true]
];
/** What became of the first hold, and `everyone` of the first and the second with the rise that is due. */
const FATES = [
	["is still open", [[false, false, 0], [false, true, 1], [true, false, 0], [true, true, 0]]],
	["was released", [[false, false, 1], [false, true, 1], [true, false, 1], [true, true, 1]]],
	["was ended by a push", [[false, false, 1], [false, true, 1], [true, false, 1], [true, true, 1]]],
	["was ended by a new activation", [[false, false, 1], [false, true, 1], [true, false, 1], [true, true, 1]]]
];

describe("two holds on one name (row 1.30)", () => {
	for (const [where, first, second] of PLACES) {
		for (const [fate, pairs] of FATES) {
			it.each(pairs)(`${where}, the first hold ${fate}: everyone %s, then %s, raises strict by %i`, (one, two, due) => {
				push(true);
				push(first);
				hold(1, one);
				const next = fate === "was ended by a new activation" ? "B" : "A";
				push(second, { activation: next, settled: fate === "was ended by a push" ? [1] : [] });
				if (fate === "was released") release({ activation: "A", number: 1 });
				expect(rise(() => hold(2, two, { activation: next }))).toBe(due);
				const open = fate === "is still open" ? one || two : two;
				expect(current("zones").zones.get(LAN)?.held).toBe(second ? (open ? "all" : "outside") : undefined);
			});
		}
	}
});

describe("more than two holds, more than one zone (row 1.31)", () => {
	it("a strict hold that is gone doesn't count, a weaker one that is open doesn't either", () => {
		push(true);
		hold(1, false);
		hold(2, true);
		release({ activation: "A", number: 2 });
		push(false);
		expect(rise(() => hold(3, true))).toBe(1);
	});

	it("a strict hold that is open counts, whatever came after it", () => {
		push(true);
		hold(1, true);
		hold(2, false);
		push(false);
		expect(rise(() => hold(3, true))).toBe(0);
		expect(rise(() => hold(4, false))).toBe(0);
	});

	it("a zone that comes back and leaves again between two holds: its return raises strict, and so does a stricter hold", () => {
		push(false);
		hold(1, false);
		expect(rise(() => push(true))).toBe(1);
		push(false);
		expect(rise(() => hold(2, false))).toBe(0);
		expect(rise(() => hold(3, true))).toBe(1);
	});

	it("a hold placed before the first push counts from the first index on", () => {
		hold(1, false);
		push(true);
		push(false);
		expect(rise(() => hold(2, false))).toBe(0);
		expect(rise(() => hold(3, true))).toBe(1);
	});

	it("older with lan: true holds the zone only while it is in the index", () => {
		push(true, { older: [{ zone: LAN, lan: true }] });
		expect(rise(() => hold(1, false))).toBe(0);
		release({ activation: "A", number: 1 });
		push(false);
		expect(rise(() => hold(2, false))).toBe(1);
	});

	it("an open hold on the parent or on the child doesn't count for the other", () => {
		push(false);
		hold(1, true, { zone: PARENT });
		expect(rise(() => hold(2, true))).toBe(1);
		clear();
		clearPointers();
		push(true, { zones: [zone({ name: LAN })] });
		hold(1, true);
		expect(rise(() => hold(2, true, { zone: PARENT }))).toBe(1);
	});
});
