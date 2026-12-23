/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/bodies.test.vitest.mjs
 *	@Date: 2026-12-22T23:00:00-08:00 (1797922800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:00-08:00 (1797922800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview S2 rows 2.15 to 2.18: the store for encoded authoritative answers.
 */

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { createBodies, bodySize } from "../../src/lib/engine/bodies.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { wire } from "../helpers/codec.mjs";
import { TYPE, CLASS, a, makeResult, zeroStats } from "../helpers/reply-fixtures.mjs";

/** A body of the stored shape, without the codec, for the rows that need many. */
function fakeBody(octets, records = 1) {
	return {
		bytes: new Uint8Array(octets),
		nameEnd: 13,
		questionEnd: 17,
		ttls: [],
		records: { answers: records, authorities: 0, additionals: 0 },
		rcode: 0,
		aa: true,
		ad: false,
		error: null,
		limit: { kind: "answer", name: "example.com." },
		source: "zone"
	};
}

const MIB = 1024 * 1024;

describe("S2 bodies", () => {
	it("2.15 a miss, a set, a hit are counted and the same object comes back", () => {
		const stats = zeroStats();
		const bodies = createBodies({ stats });
		const body = fakeBody(80);
		expect(bodies.get("k")).toBeNull();
		expect(stats.bodies).toEqual({ hit: 0, miss: 1 });
		bodies.set("k", body, "fixed");
		expect(bodies.get("k")).toBe(body);
		expect(stats.bodies).toEqual({ hit: 1, miss: 1 });
		expect(bodies.get("other")).toBeNull();
		expect(stats).toEqual({ ...zeroStats(), bodies: { hit: 1, miss: 2 } });
	});

	it("2.15 a keep other than fixed or volatile is ignored", () => {
		const bodies = createBodies({ stats: zeroStats() });
		bodies.set("k", fakeBody(80), null);
		bodies.set("k", fakeBody(80), "forever");
		expect(bodies.get("k")).toBeNull();
		expect(bodies.size().entries).toBe(0);
	});

	it("2.15 a key set again under the other kind lives in one place only", () => {
		const bodies = createBodies({ stats: zeroStats() });
		const first = fakeBody(80);
		const second = fakeBody(90);
		bodies.set("k", first, "fixed");
		bodies.set("k", second, "volatile");
		expect(bodies.get("k")).toBe(second);
		expect(bodies.size().entries).toBe(1);
		expect(bodies.size().fixed.entries).toBe(0);
	});

	it("2.16 volatile filled past 8 MiB with 100,000 distinct names stays under its limit, oldest use first out; a fixed entry stays", () => {
		const bodies = createBodies({ stats: zeroStats() });
		const pinned = fakeBody(100);
		bodies.set("pinned", pinned, "fixed");
		const touched = fakeBody(100);
		bodies.set("touched", touched, "volatile");
		for (let i = 0; i < 100000; i++) {
			bodies.set(`v|name${i}.example.com.`, fakeBody(100), "volatile");
			if (i % 1000 === 0) bodies.get("touched");
		}
		const size = bodies.size();
		expect(size.volatile.size).toBeLessThanOrEqual(8 * MIB);
		expect(size.volatile.entries).toBeGreaterThan(1000);
		expect(size.volatile.entries).toBeLessThan(100000);
		expect(bodies.get("v|name0.example.com.")).toBeNull();
		expect(bodies.get("v|name99999.example.com.")).not.toBeNull();
		expect(bodies.get("touched")).toBe(touched);
		expect(bodies.get("pinned")).toBe(pinned);
		expect(size.fixed.entries).toBe(1);
	});

	it("2.16 the fixed kind has its own limit, and a flood of volatile names does not touch it", () => {
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: 4096, volatile: 2048 } });
		for (let i = 0; i < 20; i++) bodies.set(`f${i}`, fakeBody(100), "fixed");
		expect(bodies.size().fixed.size).toBeLessThanOrEqual(4096);
		const kept = bodies.size().fixed.entries;
		expect(kept).toBeGreaterThan(0);
		expect(kept).toBeLessThan(20);
		for (let i = 0; i < 1000; i++) bodies.set(`v${i}`, fakeBody(100), "volatile");
		expect(bodies.size().fixed.entries).toBe(kept);
		expect(bodies.size().volatile.size).toBeLessThanOrEqual(2048);
	});

	it("2.17 a body of 60 A records counts as bodySize, overhead included", () => {
		const reply = createReply({ wire, stats: zeroStats() });
		const answers = [];
		for (let i = 0; i < 60; i++) answers.push(a("www.example.com.", `10.0.10.${i + 1}`));
		const body = reply.body({ name: "www.example.com.", type: TYPE.A, class: CLASS.IN }, makeResult({ answers }));
		const key = "default|1|1|0|1|www.example.com.";
		expect(bodySize(body, key)).toBe(body.bytes.length + 64 * 60 + 2 * key.length + 480);
		const bodies = createBodies({ stats: zeroStats() });
		bodies.set(key, body, "fixed");
		expect(bodies.size().size).toBe(bodySize(body, key));
		expect(bodies.size().entries).toBe(1);
	});

	it("2.17 the allowance counts records in all three sections", () => {
		const body = { ...fakeBody(100), records: { answers: 1, authorities: 2, additionals: 3 } };
		expect(bodySize(body, "abc")).toBe(100 + 64 * 6 + 6 + 480);
	});

	it("2.17 a body larger than its limit is not stored", () => {
		const stats = zeroStats();
		const bodies = createBodies({ stats, limit: { fixed: 1000, volatile: 1000 } });
		bodies.set("big", fakeBody(2000), "fixed");
		bodies.set("bigger", fakeBody(2000), "volatile");
		expect(bodies.size()).toMatchObject({ entries: 0, size: 0 });
		expect(bodies.get("big")).toBeNull();
	});

	it("2.17 a body whose size equals the limit is stored; one octet over is not", () => {
		const exact = fakeBody(97);
		const size = bodySize(exact, "k1");
		expect(size).toBe(97 + 64 + 4 + 480);
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: size, volatile: size } });
		bodies.set("k1", exact, "fixed");
		expect(bodies.size().fixed).toEqual({ entries: 1, size });
		bodies.set("k2", fakeBody(98), "volatile");
		expect(bodies.size().volatile).toEqual({ entries: 0, size: 0 });
		expect(bodies.size().fixed).toEqual({ entries: 1, size });
	});

	it("a key set again in the same kind replaces the old body and the sizes stay right", () => {
		const bodies = createBodies({ stats: zeroStats() });
		const second = fakeBody(200);
		bodies.set("k", fakeBody(100), "fixed");
		bodies.set("k", second, "fixed");
		expect(bodies.get("k")).toBe(second);
		expect(bodies.size()).toMatchObject({ entries: 1, size: bodySize(second, "k") });
		bodies.set("k", fakeBody(100), "fixed");
		expect(bodies.size().size).toBe(bodySize(fakeBody(100), "k"));
	});

	it("a key set again with a body over the limit drops the old entry and stores nothing", () => {
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: 1000, volatile: 1000 } });
		bodies.set("k", fakeBody(100), "fixed");
		bodies.set("k", fakeBody(2000), "fixed");
		expect(bodies.get("k")).toBeNull();
		expect(bodies.size()).toMatchObject({ entries: 0, size: 0 });
	});

	it("2.18 drop empties it for good: a miss, nothing kept, size 0", () => {
		const stats = zeroStats();
		const bodies = createBodies({ stats });
		bodies.set("k", fakeBody(80), "fixed");
		bodies.set("v", fakeBody(80), "volatile");
		bodies.drop();
		expect(bodies.get("k")).toBeNull();
		expect(bodies.get("v")).toBeNull();
		expect(stats.bodies.miss).toBe(2);
		bodies.set("k", fakeBody(80), "fixed");
		bodies.set("v", fakeBody(80), "volatile");
		expect(bodies.get("k")).toBeNull();
		expect(bodies.size()).toMatchObject({ entries: 0, size: 0 });
	});

	it("2.17 a body over the limit is refused and pushes no other body out", () => {
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: 1000, volatile: 1000 } });
		const kept = fakeBody(100);
		bodies.set("k", kept, "fixed");
		bodies.set("big", fakeBody(2000), "fixed");
		expect(bodies.get("k")).toBe(kept);
		expect(bodies.size().entries).toBe(1);
	});

	it("2.16 using a body again and again changes no map: no key is deleted and set again", () => {
		const bodies = createBodies({ stats: zeroStats() });
		bodies.set("k", fakeBody(9), "fixed");
		bodies.set("v", fakeBody(9), "volatile");
		const removed = vi.spyOn(Map.prototype, "delete");
		const added = vi.spyOn(Map.prototype, "set");
		try {
			for (let i = 0; i < 100; i++) {
				bodies.get("k");
				bodies.get("v");
			}
			expect(removed).not.toHaveBeenCalled();
			expect(added).not.toHaveBeenCalled();
		} finally {
			removed.mockRestore();
			added.mockRestore();
		}
	});

	it("2.16 a body that is used again is the last to go, and one that is not is the first", () => {
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: 3 * bodySize(fakeBody(100), "kN"), volatile: MIB } });
		for (const key of ["k1", "k2", "k3"]) bodies.set(key, fakeBody(100), "fixed");
		bodies.get("k1");
		bodies.set("k4", fakeBody(100), "fixed");
		expect(bodies.get("k2")).toBeNull();
		expect(bodies.get("k1")).not.toBeNull();
		expect(bodies.get("k3")).not.toBeNull();
		expect(bodies.get("k4")).not.toBeNull();
		bodies.set("k5", fakeBody(100), "fixed");
		bodies.set("k6", fakeBody(100), "fixed");
		expect(bodies.size().fixed.entries).toBe(3);
	});

	it("2.16 a volatile body that was used once still goes when newer ones fill the store", () => {
		const bodies = createBodies({ stats: zeroStats(), limit: { fixed: MIB, volatile: 3 * bodySize(fakeBody(100), "vN") } });
		bodies.set("v0", fakeBody(100), "volatile");
		bodies.get("v0");
		for (const key of ["v1", "v2", "v3"]) bodies.set(key, fakeBody(100), "volatile");
		expect(bodies.get("v0")).toBeNull();
		expect(bodies.size().volatile.entries).toBe(3);
	});

	it("2.18 drop lets the bodies go while the store itself is still held", async () => {
		setFlagsFromString("--expose-gc");
		const collect = runInNewContext("gc");
		const bodies = createBodies({ stats: zeroStats() });
		const held = (() => {
			const body = fakeBody(9);
			bodies.set("k", body, "fixed");
			return new WeakRef(body);
		})();
		bodies.drop();
		await new Promise((resolve) => setImmediate(resolve));
		collect();
		expect(held.deref()).toBeUndefined();
		expect(bodies.size().entries).toBe(0);
	});
});
