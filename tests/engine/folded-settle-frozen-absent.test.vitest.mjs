/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/folded-settle-frozen-absent.test.vitest.mjs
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
 * @fileoverview Slice S1 fixes after review (CLDMV/digby#13): the codec's own folded form (finding 2), `settle` changing what it keeps last
 * (3), the deep frozen check (4), `older` in the index (5), the first hold on an absent name (6). Finding 7 removes code and has no row.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { isFolded } from "../../src/lib/engine/names.mjs";
import { clear, inspect, place, release, settle } from "../../src/lib/holds.mjs";
import { clearPointers, current } from "../../src/lib/state.mjs";
import { container, zone } from "../helpers/snapshots.mjs";

const LAN = "lan.example.com.";

beforeEach(() => {
	clear();
	clearPointers();
});

const push = (args = {}) => {
	const made = container({ zones: [zone({ name: "example.com." }), zone({ name: LAN })], ...args });
	settle({ activation: made.activation, settled: made.settled, index: buildIndex(made) });
	return made;
};
const hold = (number, over = {}) => ({ zone: LAN, activation: "A", number, everyone: false, ...over });
const refusalOf = (call) => {
	try {
		call();
		return null;
	} catch (err) {
		return err;
	}
};

describe("isFolded takes only the codec's folded form (finding 2)", () => {
	it("refuses names the codec would write another way", () => {
		for (const bad of ["my home.", "a$b.example.", "a\\-b.example.", "\\101x.example.", "\\999.example.", "\\256.example.", "a(b.", "a;b.", "a@b.", 'a"b.', "\\033.", "\\126.", "a\\", "a\\0.", "a b.example."]) {
			expect(isFolded(bad), bad).toBe(false);
		}
	});

	it("takes names in the form the codec writes", () => {
		for (const good of [".", "example.com.", "my\\032home.", "a\\$b.example.", "a\\@b.", "a\\(b\\).", "a\\;b.", 'a\\"b.', "a\\\\b.", "a\\.b.example.", "\\000.", "\\127.", "\\255.", "_dmarc.example.", "a-b.c+d.", "xn--9a.example."]) {
			expect(isFolded(good), good).toBe(true);
		}
	});

	it("refuses a hold on such a name instead of answering ok and holding nothing (row 1.27)", () => {
		push();
		const before = current("zones");
		for (const zoneName of ["my home.", "a$b.example.", "\\101x.example."]) {
			expect(refusalOf(() => place(hold(1, { zone: zoneName }))), zoneName).toMatchObject({ code: "BAD_HOLD", field: "zone" });
		}
		expect(inspect().holds).toEqual([]);
		expect(current("zones")).toBe(before);
	});

	it("refuses such a name as a snapshot key and in failed and disabled", () => {
		const bad = "my home.";
		expect(() => buildIndex(container({ zones: { [bad]: zone({ name: bad }) } }))).toThrow(/folded/);
		expect(() => buildIndex(container({ failed: [{ zone: bad, hidden: false }] }))).toThrow(/folded/);
		expect(() => buildIndex(container({ disabled: [{ zone: bad, hidden: false }] }))).toThrow(/folded/);
	});
});

describe("settle changes what it keeps last (finding 3)", () => {
	it("a throw half way leaves holds, index and strict as they were", () => {
		push();
		place(hold(1));
		place(hold(2, { everyone: true }));
		const index = current("zones");
		const kept = inspect();
		const made = container({ zones: [zone({ name: "example.com." }), zone({ name: LAN })], version: 2 });
		const settled = new Proxy([1, 2], {
			get(target, property, receiver) {
				if (property === "1") throw new Error("boom");
				return Reflect.get(target, property, receiver);
			}
		});
		expect(() => settle({ activation: "A", settled, index: buildIndex(made) })).toThrow("boom");
		expect(current("zones")).toBe(index);
		expect(inspect()).toEqual(kept);
		expect(inspect().holds.map((entry) => entry.number)).toEqual([1, 2]);
	});
});

describe("a snapshot is frozen all the way down (finding 4)", () => {
	const loose = (name, over) => Object.freeze({ ...zone({ name }), ...over });

	it("refuses a loose visibility, variants or forward.to", () => {
		const made = (snapshot) => () => buildIndex(container({ zones: { [snapshot.zone]: snapshot } }));
		expect(made(loose("a.example.com.", { visibility: { setting: "auto", effective: "all" } }))).toThrow(/frozen/);
		expect(made(loose("b.example.com.", { variants: { all: Object.freeze({ nodes: Object.freeze({}) }) } }))).toThrow(/frozen/);
		const forward = zone({ name: "f.example.com.", kind: "forward" });
		expect(made(Object.freeze({ ...forward, forward: Object.freeze({ to: ["10.0.10.53"] }) }))).toThrow(/frozen/);
	});

	it("skips typed arrays and takes a frozen cycle", () => {
		const cyclic = {};
		cyclic.self = cyclic;
		Object.freeze(cyclic);
		const snapshot = loose("a.example.com.", { blob: new Uint8Array(4), cyclic });
		expect(buildIndex(container({ zones: [snapshot] })).count.zones).toBe(1);
	});

	it("does not walk an unchanged snapshot again", () => {
		let reads = 0;
		const base = zone({ name: "a.example.com." });
		const counted = Object.defineProperty({ ...base }, "extra", {
			enumerable: true,
			get() {
				reads++;
				return Object.freeze({ inner: 1 });
			}
		});
		Object.freeze(counted);
		buildIndex(container({ zones: [counted] }));
		expect(reads).toBe(1);
		buildIndex(container({ zones: [counted, zone({ name: "b.example.com." })], version: 2 }));
		buildIndex(container({ zones: [counted], version: 3 }));
		expect(reads).toBe(1);
	});
});

describe("the index keeps older (finding 5)", () => {
	it("is the container's own frozen list", () => {
		const made = container({ zones: [zone({ name: LAN })], older: [{ zone: LAN, lan: true, since: 5, code: "BAD", message: "m" }] });
		const index = buildIndex(made);
		expect(index.older).toBe(made.older);
		expect(Object.isFrozen(index.older)).toBe(true);
	});
});

describe("the first hold on a name that isn't in the index (finding 6, row 1.19)", () => {
	it("a zone switched off, then held, then made private: the first hold raises strict, an equal second doesn't, a stricter third does", () => {
		push();
		push({ zones: [zone({ name: "example.com." }), zone({ name: LAN, disabled: true })], version: 2 });
		const off = current("zones");
		expect(off.zones.has(LAN)).toBe(false);
		place(hold(1));
		const first = current("zones");
		expect(first).not.toBe(off);
		expect(first.strict).toBe(off.strict + 1);
		expect(inspect().strict).toBe(first.strict);
		expect(first.zones).toEqual(off.zones);
		place(hold(2));
		expect(current("zones")).toBe(first);
		place(hold(3, { everyone: true }));
		expect(current("zones").strict).toBe(first.strict + 1);
		push({ zones: [zone({ name: "example.com." }), zone({ name: LAN, hidden: true })], version: 3 });
		const now = current("zones");
		expect(now.zones.get(LAN).held).toBe("all");
		expect(now.strict).toBeGreaterThan(first.strict);
	});

	it("a zone deleted and created again as private: a hold in between raises strict", () => {
		push();
		push({ zones: [zone({ name: "example.com." })], version: 2 });
		const gone = current("zones");
		place(hold(1));
		expect(current("zones").strict).toBe(gone.strict + 1);
		push({ zones: [zone({ name: "example.com." }), zone({ name: LAN, hidden: true })], version: 3 });
		expect(current("zones").zones.get(LAN)).toMatchObject({ held: "outside", hidden: true });
	});

	it("after the last hold on the name ends, the next first hold raises strict again", () => {
		push({ zones: [zone({ name: "example.com." })] });
		place(hold(1));
		const one = current("zones").strict;
		release({ activation: "A", number: 1 });
		expect(current("zones").strict).toBe(one);
		place(hold(2));
		expect(current("zones").strict).toBe(one + 1);
	});

	it("before the first push, a hold still changes nothing", () => {
		const base = inspect().strict;
		place(hold(1));
		expect(current("zones")).toBeNull();
		expect(inspect().strict).toBe(base);
	});
});
