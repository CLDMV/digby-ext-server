/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/holds.test.vitest.mjs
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
 * @fileoverview The holds and the `strict` counter (CLDMV/digby#13 slice S1, rows 1.19 to 1.21 and 1.23 to 1.29), at the level of
 * `src/lib/holds.mjs`: the leaves are thin, and their composed side is in zones-leaves.test.vitest.mjs.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { buildIndex } from "../../src/lib/engine/intake.mjs";
import { withHolds } from "../../src/lib/engine/holds.mjs";
import { clear, inspect, place, release, settle } from "../../src/lib/holds.mjs";
import { clearPointers, current } from "../../src/lib/state.mjs";
import { container, zone } from "../helpers/snapshots.mjs";

const LAN = "lan.example.com.";

beforeEach(() => {
	clear();
	clearPointers();
});

/** Push a container the way the leaf does: build the index, then settle. */
const push = (args = {}) => {
	const made = container({ zones: [zone({ name: "example.com." }), zone({ name: LAN })], ...args });
	settle({ activation: made.activation, settled: made.settled, index: buildIndex(made) });
	return made;
};

const hold = (number, over = {}) => ({ zone: LAN, activation: "A", number, everyone: false, ...over });
const held = () => current("zones").zones.get(LAN).held;
const strict = () => current("zones").strict;

/** The refusal of `call`, or null. */
const refusalOf = (call) => {
	try {
		call();
		return null;
	} catch (err) {
		return err;
	}
};

describe("hold (row 1.19)", () => {
	it("makes a new index with held \"outside\", then \"all\", and strict one higher each time", () => {
		push();
		const first = current("zones");
		const base = strict();
		place(hold(1));
		const second = current("zones");
		expect(second).not.toBe(first);
		expect(second.zones.get(LAN).held).toBe("outside");
		expect(second.strict).toBe(base + 1);
		place(hold(2, { everyone: true }));
		expect(held()).toBe("all");
		expect(strict()).toBe(base + 2);
		expect(first.zones.get(LAN).held).toBeNull();
		expect(first.strict).toBe(base);
		expect(second.zones.get(LAN).held).toBe("outside");
	});

	it("marks nothing for an unknown name, but the first hold on it raises strict and a second changes nothing", () => {
		push();
		const before = current("zones");
		place(hold(1, { zone: "nowhere.example.com." }));
		const after = current("zones");
		expect(after).not.toBe(before);
		expect(after.zones).toEqual(before.zones);
		expect(strict()).toBe(before.strict + 1);
		place(hold(2, { zone: "nowhere.example.com." }));
		expect(current("zones")).toBe(after);
	});

	it("marks nothing before the first push, and the first index that has the zone gets it", () => {
		const base = inspect().strict;
		place(hold(1, { everyone: true }));
		expect(current("zones")).toBeNull();
		expect(inspect().strict).toBe(base);
		push();
		expect(held()).toBe("all");
	});

	it("leaves the shared prepared object alone", () => {
		const made = container({ zones: [zone({ name: LAN })] });
		const index = buildIndex(made);
		const shared = index.zones.get(LAN);
		const out = withHolds(index, [{ zone: LAN, everyone: true }], 9);
		expect(out.zones.get(LAN)).not.toBe(shared);
		expect(shared.held).toBeNull();
		expect(out.strict).toBe(9);
		expect(index.strict).toBe(0);
		expect(withHolds(index, [{ zone: LAN, everyone: true }, { zone: LAN, everyone: false }], 0).zones.get(LAN).held).toBe("all");
	});
});

describe("equal holds, settled, release (row 1.20)", () => {
	it("a second equal hold leaves the index and strict as they are", () => {
		push();
		place(hold(1));
		const index = current("zones");
		place(hold(2));
		expect(current("zones")).toBe(index);
		expect(strict()).toBe(index.strict);
	});

	it("a push that names the first leaves the zone held; one that names both frees it", () => {
		push();
		place(hold(1));
		place(hold(2));
		push({ settled: [1] });
		expect(held()).toBe("outside");
		place(hold(3, { everyone: true }));
		push({ settled: [2, 3] });
		expect(held()).toBeNull();
	});

	it("release ends one hold, the other stays, and a second release is no error", () => {
		push();
		place(hold(1));
		place(hold(2));
		release({ activation: "A", number: 1 });
		expect(held()).toBe("outside");
		release({ activation: "A", number: 2 });
		expect(held()).toBeNull();
		expect(refusalOf(() => release({ activation: "A", number: 2 }))).toBeNull();
		expect(held()).toBeNull();
	});

	it("a release that changes nothing leaves the index alone", () => {
		push();
		place(hold(1, { everyone: true }));
		place(hold(2));
		const index = current("zones");
		release({ activation: "A", number: 2 });
		expect(current("zones")).toBe(index);
	});

	it("a release does not raise strict", () => {
		push();
		place(hold(1));
		const base = strict();
		release({ activation: "A", number: 1 });
		expect(strict()).toBe(base);
	});
});

describe("what ends a hold (row 1.21)", () => {
	it("a good new version with no settled leaves the zone held", () => {
		push();
		place(hold(1));
		push({ version: 2 });
		expect(held()).toBe("outside");
	});

	it("a push from a new activation frees it", () => {
		push();
		place(hold(1));
		push({ activation: "B" });
		expect(held()).toBeNull();
		expect(inspect().holds).toEqual([]);
	});

	it("a hold that waited for its zone lands on it, and strict goes up", () => {
		push({ zones: [zone({ name: "example.com." })] });
		place(hold(1, { everyone: true }));
		const base = strict();
		push({ version: 2 });
		expect(held()).toBe("all");
		expect(strict()).toBe(base + 1);
	});
});

describe("a hold whose zone leaves and comes back", () => {
	it("is re-applied, and strict goes up, when a later push brings the zone back", () => {
		push();
		place(hold(1));
		push({ zones: [zone({ name: "example.com." })], version: 2 });
		expect(current("zones").zones.has(LAN)).toBe(false);
		expect(inspect().holds).toHaveLength(1);
		const base = strict();
		push({ version: 3 });
		expect(held()).toBe("outside");
		expect(strict()).toBe(base + 1);
	});

	it("is ended by a release even when the zone has left, and the index stays the same object", () => {
		push();
		place(hold(1));
		push({ zones: [zone({ name: "example.com." })], version: 2 });
		const index = current("zones");
		release({ activation: "A", number: 1 });
		expect(inspect().holds).toEqual([]);
		expect(current("zones")).toBe(index);
	});
});

describe("a hold that is refused or ended first (rows 1.23, 1.27)", () => {
	it("a release that came first refuses the hold with HOLD_ENDED on number, and a new number is taken (row 1.23)", () => {
		push();
		const before = current("zones");
		release({ activation: "A", number: 13 });
		const err = refusalOf(() => place(hold(13)));
		expect(err).toMatchObject({ code: "HOLD_ENDED", field: "number" });
		expect(current("zones")).toBe(before);
		place(hold(14));
		expect(held()).toBe("outside");
	});

	it("a repeated release counts as the newest when the oldest is dropped (row 1.23)", () => {
		push();
		release({ activation: "A", number: 1 });
		release({ activation: "A", number: 2 });
		release({ activation: "A", number: 1 });
		for (let number = 3; number <= 1001; number++) release({ activation: "A", number });
		const numbers = inspect().remembered.map((entry) => entry.number);
		expect(numbers).toHaveLength(1000);
		expect(numbers).toContain(1);
		expect(numbers).not.toContain(2);
	});

	it("remembers the last 1,000 unknown releases (row 1.23)", () => {
		push();
		for (let number = 1; number <= 1001; number++) release({ activation: "A", number });
		const list = inspect().remembered;
		expect(list).toHaveLength(1000);
		expect(list[0]).toEqual({ activation: "A", number: 2 });
		expect(list.at(-1)).toEqual({ activation: "A", number: 1001 });
	});

	it("refuses each malformed argument with BAD_HOLD and its field (row 1.27)", () => {
		push();
		const bad = [
			[{ zone: 5 }, "zone"],
			[{ zone: undefined }, "zone"],
			[{ zone: "LAN.example.com." }, "zone"],
			[{ zone: "lan.example.com" }, "zone"],
			[{ zone: "a..example.com." }, "zone"],
			[{ zone: "\u00e9.example.com." }, "zone"],
			[{ activation: "" }, "activation"],
			[{ activation: 7 }, "activation"],
			[{ number: 1.5 }, "number"],
			[{ number: "1" }, "number"],
			[{ number: undefined }, "number"],
			[{ everyone: "yes" }, "everyone"],
			[{ everyone: undefined }, "everyone"]
		];
		for (const [over, field] of bad) {
			const err = refusalOf(() => place(hold(1, over)));
			expect(err, JSON.stringify(over)).toMatchObject({ code: "BAD_HOLD", field });
		}
		expect(refusalOf(() => place(null))).toMatchObject({ code: "BAD_HOLD" });
		expect(inspect().holds).toEqual([]);
	});

	it("refuses a number in use (row 1.27)", () => {
		push();
		place(hold(1));
		expect(refusalOf(() => place(hold(1, { everyone: true })))).toMatchObject({ code: "BAD_HOLD", field: "number" });
		expect(held()).toBe("outside");
	});

	it("refuses a malformed release", () => {
		expect(refusalOf(() => release({ activation: "", number: 1 }))).toMatchObject({ code: "BAD_HOLD", field: "activation" });
		expect(refusalOf(() => release({ activation: "A", number: "1" }))).toMatchObject({ code: "BAD_HOLD", field: "number" });
	});
});

describe("activations (rows 1.24, 1.28)", () => {
	it("refuses a hold from another activation once a push is accepted, and still takes its release (row 1.24)", () => {
		push();
		expect(refusalOf(() => place(hold(1, { activation: "B" })))).toMatchObject({ code: "HOLD_ENDED", field: "activation" });
		expect(refusalOf(() => release({ activation: "B", number: 2 }))).toBeNull();
		push({ activation: "B" });
		expect(refusalOf(() => place(hold(3, { activation: "B" })))).toBeNull();
		expect(held()).toBe("outside");
		expect(refusalOf(() => place(hold(4, { activation: "A" })))).toMatchObject({ code: "HOLD_ENDED", field: "activation" });
	});

	it("keeps a release that came from the next activation across that activation's first push (row 1.24)", () => {
		push();
		release({ activation: "B", number: 5 });
		push({ activation: "B" });
		expect(refusalOf(() => place(hold(5, { activation: "B" })))).toMatchObject({ code: "HOLD_ENDED", field: "number" });
		expect(refusalOf(() => place(hold(6, { activation: "B" })))).toBeNull();
	});

	it("keeps a release of its own activation across that activation's push (row 1.24)", () => {
		push({ activation: "B" });
		release({ activation: "B", number: 5 });
		push({ activation: "B" });
		expect(refusalOf(() => place(hold(5, { activation: "B" })))).toMatchObject({ code: "HOLD_ENDED", field: "number" });
	});

	it("drops what is remembered of other activations at a push", () => {
		release({ activation: "A", number: 5 });
		release({ activation: "B", number: 6 });
		push({ activation: "B" });
		expect(inspect().remembered).toEqual([{ activation: "B", number: 6 }]);
	});

	it("takes a hold before any push, and the first push of its activation leaves it held, another's frees it (row 1.24)", () => {
		place(hold(1));
		push({ activation: "A" });
		expect(held()).toBe("outside");
		push({ activation: "B" });
		expect(held()).toBeNull();
	});

	it("identifies a hold by activation and number together (row 1.28)", () => {
		push({ activation: "B" });
		place(hold(1, { activation: "B" }));
		release({ activation: "A", number: 1 });
		expect(held()).toBe("outside");
		release({ activation: "B", number: 1 });
		expect(held()).toBeNull();
	});

	it("settled means numbers of the push's own activation (row 1.28)", () => {
		push({ activation: "B" });
		place(hold(1, { activation: "B" }));
		release({ activation: "A", number: 1 });
		const made = container({ zones: [zone({ name: "example.com." }), zone({ name: LAN })], activation: "B", settled: [1] });
		settle({ activation: "B", settled: made.settled, index: buildIndex(made) });
		expect(held()).toBeNull();
		expect(inspect().holds).toEqual([]);
	});
});

describe("strict (row 1.25)", () => {
	/** How much strict rose from pushing `from` and then `to`. */
	const rise = (from, to) => {
		clear();
		clearPointers();
		settle({ activation: "A", settled: [], index: buildIndex(from) });
		const base = inspect().strict;
		settle({ activation: "A", settled: [], index: buildIndex(to) });
		expect(current("zones").strict).toBe(inspect().strict);
		return inspect().strict - base;
	};
	const one = (over = {}, extra = {}) => container({ zones: [zone({ name: LAN, ...over })], ...extra });

	it("goes up by one when a visible zone turns hidden", () => {
		expect(rise(one(), one({ hidden: true }))).toBe(1);
	});

	it("goes up when a zone turns failed and hidden", () => {
		expect(rise(one(), container({ failed: [{ zone: LAN, hidden: true }] }))).toBe(1);
	});

	it("goes up when a zone turns failed and not hidden", () => {
		expect(rise(one(), container({ failed: [{ zone: LAN, hidden: false }] }))).toBe(1);
	});

	it("goes up when a zone gets lan: true", () => {
		expect(rise(one(), one({}, { older: [{ zone: LAN, lan: true }] }))).toBe(1);
	});

	it("goes up when a zone gets stripped", () => {
		expect(rise(one(), one({ stripped: true }))).toBe(1);
	});

	it("goes up when a forward zone's view list changes", () => {
		const forward = (views) => container({ zones: [zone({ name: LAN, kind: "forward", views })] });
		expect(rise(forward("*"), forward(["lan"]))).toBe(1);
		expect(rise(forward(["lan"]), forward(["lan", "tailnet"]))).toBe(1);
		expect(rise(forward(["lan", "tailnet"]), forward(["lan"]))).toBe(1);
		expect(rise(forward(["lan", "tailnet"]), forward(["tailnet", "lan"]))).toBe(0);
		expect(rise(forward(["lan"]), forward("*"))).toBe(1);
	});

	it("goes up when a zone's kind changes", () => {
		expect(rise(one(), one({ kind: "secondary" }))).toBe(1);
	});

	it("goes up once for a push that narrows several zones", () => {
		const both = (over) => container({ zones: [zone({ name: LAN, ...over }), zone({ name: "example.com.", ...over })] });
		expect(rise(both({}), both({ hidden: true }))).toBe(1);
	});

	it("stays when only records change", () => {
		expect(rise(one(), one({ nodes: { "www.lan.example.com.": { ent: false, delegation: false, glue: false, rrsets: {} } } }))).toBe(0);
	});

	it("stays when a hidden zone turns visible, and for the same snapshot again", () => {
		expect(rise(one({ hidden: true }), one({ hidden: false }))).toBe(0);
		const same = zone({ name: LAN });
		expect(rise(container({ zones: [same] }), container({ zones: [same] }))).toBe(0);
	});

	it("stays when a zone is new", () => {
		expect(rise(container({ zones: [zone({ name: "example.com." })] }), container({ zones: [zone({ name: "example.com." }), zone({ name: LAN, hidden: true })] }))).toBe(0);
	});

	it("reads nothing of an unchanged snapshot, also with older lan: true on it (rows 1.7, 1.25)", () => {
		const log = [];
		const snapshot = new Proxy(zone({ name: LAN }), {
			get(target, property, receiver) {
				log.push(String(property));
				return Reflect.get(target, property, receiver);
			}
		});
		const made = (version, older) => container({ zones: { [LAN]: snapshot }, version, older });
		settle({ activation: "A", settled: [], index: buildIndex(made(1, [{ zone: LAN, lan: true }])) });
		log.length = 0;
		const base = inspect().strict;
		settle({ activation: "A", settled: [], index: buildIndex(made(2, [{ zone: LAN, lan: true }])) });
		expect(new Set(log)).toEqual(new Set(["zone"]));
		expect(inspect().strict).toBe(base);
	});

	it("is raised by a hold and not reset by a push", () => {
		push();
		const start = strict();
		place(hold(1));
		const base = strict();
		expect(base).toBe(start + 1);
		push({ version: 2 });
		expect(strict()).toBe(base);
		expect(inspect().strict).toBe(base);
	});
});

describe("older with lan: true (row 1.26)", () => {
	it("is held outside, a hold on top makes it all, its end goes back to outside, and a push with lan: false frees it", () => {
		const snapshot = zone({ name: LAN });
		const lan = (flag) => container({ zones: [snapshot], older: [{ zone: LAN, lan: flag }] });
		const pushed = (made) => settle({ activation: "A", settled: made.settled, index: buildIndex(made) });
		pushed(lan(true));
		expect(held()).toBe("outside");
		place(hold(1, { everyone: true }));
		expect(held()).toBe("all");
		release({ activation: "A", number: 1 });
		expect(held()).toBe("outside");
		pushed(lan(false));
		expect(held()).toBeNull();
		const shared = buildIndex(lan(false)).zones.get(LAN);
		expect(shared.held).toBeNull();
		expect(Object.isFrozen(shared)).toBe(true);
	});

	it("is not weakened by a hold that is only outside", () => {
		const snapshot = zone({ name: LAN });
		const made = container({ zones: [snapshot], older: [{ zone: LAN, lan: true }] });
		settle({ activation: "A", settled: [], index: buildIndex(made) });
		const index = current("zones");
		place(hold(1));
		expect(current("zones")).toBe(index);
		expect(held()).toBe("outside");
	});
});

describe("clear (row 1.29)", () => {
	it("empties the holds, the remembered releases and the accepted push, and keeps the counter", () => {
		push();
		place(hold(1));
		release({ activation: "A", number: 9 });
		const base = inspect().strict;
		expect(base).toBeGreaterThan(0);
		clear();
		clearPointers();
		expect(inspect()).toEqual({ holds: [], remembered: [], pushed: null, strict: base });
		expect(refusalOf(() => place(hold(1, { activation: "C" })))).toBeNull();
		release({ activation: "C", number: 1 });
		release({ activation: "C", number: 2 });
		place(hold(3, { activation: "C" }));
		// Nothing is served before the first push of the new activation: a hold or release must not bring the old zones back.
		expect(current("zones")).toBeNull();
		push({ activation: "C" });
		expect(inspect().strict).toBeGreaterThanOrEqual(base);
		expect(held()).toBe("outside");
	});

	it("leaves no old hold on the first index of the next activation", () => {
		push();
		place(hold(1));
		clear();
		clearPointers();
		push({ activation: "C" });
		expect(held()).toBeNull();
		expect(current("zones").strict).toBeGreaterThanOrEqual(1);
	});
});
