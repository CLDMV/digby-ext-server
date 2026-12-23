/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/limiter-order.test.vitest.mjs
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
 * @fileoverview The limiter's use order and slip count (CLDMV/digby#13 slice S4, fix round 1): using a bucket does not
 * touch the `Map`, and a pass does not restart the slip count (section 9.1).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createLimiter } from "../../src/lib/engine/limiter.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createClock } from "../helpers/clock.mjs";

const ANSWER = { kind: "answer", name: "www.example.com." };
const at = (i) => Uint8Array.of(11 + (i >> 16), (i >> 8) & 255, i & 255, 1);

const make = (rrl = {}) => {
	const clock = createClock();
	const limiter = createLimiter({ clock, policy: readPolicy({ rrl: { rate: 5, slip: 2, ...rrl } }) });
	const take = (address = parseAddress("203.0.113.9")) =>
		limiter.take({ address, limit: ANSWER, internal: false, cookie: "none", transport: "udp" });
	return { clock, limiter, take };
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("using a bucket", () => {
	it("never deletes from the map, however often one bucket is used", () => {
		const { take } = make({ rate: 10000 });
		take();
		const deleted = vi.spyOn(Map.prototype, "delete");
		const added = vi.spyOn(Map.prototype, "set");
		for (let i = 0; i < 1000; i++) take();
		expect(deleted).not.toHaveBeenCalled();
		expect(added).not.toHaveBeenCalled();
	});

	it("deletes exactly one bucket for a new network when the map is full", () => {
		const { limiter, take } = make();
		for (let i = 0; i < 65536; i++) take(at(i));
		const deleted = vi.spyOn(Map.prototype, "delete");
		take(at(65536));
		expect(deleted).toHaveBeenCalledTimes(1);
		expect(limiter.size()).toBe(65536);
	});

	it("still drops the least recently used bucket after others were used again", () => {
		const { limiter, take } = make();
		for (let i = 0; i < 65536; i++) take(at(i));
		// Use the oldest again: now network 1 is the oldest.
		take(at(0));
		for (let i = 0; i < 5; i++) take(at(1));
		take(at(65536));
		expect(limiter.size()).toBe(65536);
		// Network 1 has spent 6 replies, so it is limited unless it was dropped. Network 2 was the oldest and is the one dropped.
		expect(take(at(1))).not.toBe("pass");
		// Network 2 starts again with a full bucket.
		for (let i = 0; i < 5; i++) expect(take(at(2))).toBe("pass");
	});

	it("starts a clean list after the buckets were dropped with rate 0", () => {
		const { limiter, take } = make();
		// Other networks than the ones used after, so a list that kept them would show.
		for (let i = 0; i < 10; i++) take(at(100000 + i));
		limiter.configure(readPolicy({ rrl: { rate: 0 } }));
		expect(limiter.size()).toBe(0);
		limiter.configure(readPolicy({ rrl: { rate: 5, slip: 2 } }));
		for (let i = 0; i < 65537; i++) take(at(i));
		expect(limiter.size()).toBe(65536);
		// Network 0 was the oldest and was dropped, so it starts full. The newest, 65536, has spent one reply.
		for (let i = 0; i < 5; i++) expect(take(at(0))).toBe("pass");
		for (let i = 0; i < 4; i++) expect(take(at(65536))).toBe("pass");
	});
});

describe("the slip count (section 9.1)", () => {
	it("counts limited replies across a pass: rate 5, slip 2, bursts of 6 every 1.2 seconds", () => {
		const { clock, take } = make();
		const results = [];
		for (let burst = 0; burst < 50; burst++) {
			for (let i = 0; i < 6; i++) results.push(take());
			clock.advance(1200);
		}
		expect(results.filter((r) => r === "pass").length).toBe(250);
		expect(results.filter((r) => r === "slip").length).toBe(25);
		expect(results.filter((r) => r === "drop").length).toBe(25);
	});

	it("keeps counting from before the pass", () => {
		const { clock, take } = make({ window: 1 });
		for (let i = 0; i < 5; i++) take();
		expect(take()).toBe("drop");
		clock.advance(10 * 1000);
		for (let i = 0; i < 5; i++) expect(take()).toBe("pass");
		expect([take(), take(), take()]).toEqual(["slip", "drop", "slip"]);
	});
});
