/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/limiter.test.vitest.mjs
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
 * @fileoverview Response rate limiting (CLDMV/digby#13 slice S4, rows 4.6 to 4.11 and 4.14).
 */

import { describe, expect, it } from "vitest";
import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createLimiter } from "../../src/lib/engine/limiter.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createClock } from "../helpers/clock.mjs";

const ADDRESS = parseAddress("203.0.113.9");
const ANSWER = { kind: "answer", name: "www.example.com." };

const make = (rrl = {}) => {
	const clock = createClock();
	const limiter = createLimiter({ clock, policy: readPolicy({ rrl: { rate: 5, slip: 2, ...rrl } }) });
	/** One UDP query with no exemptions, unless the args say otherwise. */
	const take = (args = {}) => limiter.take({ address: ADDRESS, limit: ANSWER, internal: false, cookie: "none", transport: "udp", ...args });
	return { clock, limiter, take };
};
const run = (take, count, args) => Array.from({ length: count }, () => take(args));

describe("the bucket (rows 4.6 and 4.7)", () => {
	it("passes 5, then drops and slips alternately with slip 2 (row 4.6)", () => {
		const { take } = make();
		expect(run(take, 9)).toEqual(["pass", "pass", "pass", "pass", "pass", "drop", "slip", "drop", "slip"]);
	});

	it("slips every limited reply with slip 1, drops every one with slip 0, every third with slip 3", () => {
		expect(run(make({ slip: 1 }).take, 8).slice(5)).toEqual(["slip", "slip", "slip"]);
		expect(run(make({ slip: 0 }).take, 8).slice(5)).toEqual(["drop", "drop", "drop"]);
		expect(run(make({ slip: 3 }).take, 11).slice(5)).toEqual(["drop", "drop", "slip", "drop", "drop", "slip"]);
	});

	it("passes again after a quiet window plus one second (row 4.7)", () => {
		const { clock, take } = make({ window: 15 });
		// Far past the floor of -(15 * 5): the debt stops there.
		expect(run(take, 200).slice(5)).not.toContain("pass");
		clock.advance(15 * 1000);
		expect(take()).not.toBe("pass");
		const second = make({ window: 15 });
		run(second.take, 200);
		second.clock.advance(16 * 1000);
		expect(second.take()).toBe("pass");
	});

	it("gains rate a second, up to rate", () => {
		const { clock, take } = make();
		run(take, 5);
		expect(take()).not.toBe("pass");
		clock.advance(1000);
		// The bucket was at -1 and gains 5: room for 4 more, and the 5th is limited again.
		expect(run(take, 5)).toEqual(["pass", "pass", "pass", "pass", "drop"]);
		clock.advance(60 * 1000);
		expect(run(take, 6).filter((v) => v === "pass").length).toBe(5);
	});

	it("restarts the slip count after a pass", () => {
		const { clock, take } = make({ window: 1 });
		run(take, 5);
		expect(take()).toBe("drop");
		clock.advance(10 * 1000);
		expect(run(take, 7)).toEqual(["pass", "pass", "pass", "pass", "pass", "drop", "slip"]);
	});
});

describe("which replies share a bucket (rows 4.8 and 4.9)", () => {
	it("puts random names under one zone into one bucket (row 4.8)", () => {
		const { limiter, take } = make();
		const results = [];
		for (let i = 0; i < 50; i++) results.push(take({ limit: { kind: "nxdomain", name: "example.com." } }));
		expect(limiter.size()).toBe(1);
		expect(results.filter((r) => r === "pass").length).toBe(5);
	});

	it("keeps another kind, another name and an error with no name apart", () => {
		const { limiter, take } = make();
		take({ limit: { kind: "nxdomain", name: "example.com." } });
		take({ limit: { kind: "nodata", name: "example.com." } });
		take({ limit: { kind: "nxdomain", name: "example.net." } });
		take({ limit: { kind: "error", name: "" } });
		take({ limit: { kind: "error" } });
		expect(limiter.size()).toBe(4);
	});

	it("shares a bucket inside a /24 and keeps different /24s apart", () => {
		const { limiter, take } = make();
		take({ address: parseAddress("10.0.10.5") });
		take({ address: parseAddress("10.0.10.200") });
		expect(limiter.size()).toBe(1);
		take({ address: parseAddress("10.0.11.5") });
		expect(limiter.size()).toBe(2);
	});

	it("does the same for /56, and treats a mapped address as its IPv4", () => {
		const { limiter, take } = make();
		take({ address: parseAddress("2001:db8:0:1::1") });
		take({ address: parseAddress("2001:db8:0:ff:aaaa::2") });
		expect(limiter.size()).toBe(1);
		take({ address: parseAddress("2001:db8:0:100::1") });
		expect(limiter.size()).toBe(2);
		take({ address: parseAddress("10.0.10.5") });
		take({ address: parseAddress("::ffff:10.0.10.5") });
		expect(limiter.size()).toBe(3);
	});
});

describe("who is never limited (rows 4.10 and 4.14)", () => {
	it("passes an internal client, a valid cookie, an exempt address and TCP, however many", () => {
		const { take } = make({ exempt: ["10.0.10.0/24", "2001:db8::/32"] });
		const cases = [{ internal: true }, { cookie: "valid" }, { address: parseAddress("10.0.10.77") }, { address: parseAddress("2001:db8:5::1") }, { transport: "tcp" }];
		for (const args of cases) expect(new Set(run(take, 300, args)), JSON.stringify(args)).toEqual(new Set(["pass"]));
	});

	it("limits a client with an invalid or no cookie, and an address outside the exempt range", () => {
		const { take } = make({ exempt: ["10.0.10.0/24"] });
		expect(run(take, 8, { cookie: "invalid" }).slice(5)).not.toContain("pass");
		const other = make({ exempt: ["10.0.10.0/24"] }).take;
		expect(run(other, 8, { cookie: "none", address: parseAddress("10.0.11.1") }).slice(5)).not.toContain("pass");
	});

	it("exempts by address for an error with no view known, and limits it otherwise (row 4.14)", () => {
		const { take } = make({ exempt: ["203.0.113.0/24"] });
		const error = { limit: { kind: "error", name: "" }, internal: false };
		expect(new Set(run(take, 100, error))).toEqual(new Set(["pass"]));
		const plain = make({ exempt: ["198.51.100.0/24"] }).take;
		expect(run(plain, 8, error).slice(5)).not.toContain("pass");
	});

	it("passes everything with rate 0, and keeps no buckets", () => {
		const { limiter, take } = make({ rate: 0 });
		expect(new Set(run(take, 100))).toEqual(new Set(["pass"]));
		expect(limiter.size()).toBe(0);
	});

	it("does not keep a bucket for an exempt query", () => {
		const { limiter, take } = make();
		take({ internal: true });
		take({ cookie: "valid" });
		take({ transport: "tcp" });
		expect(limiter.size()).toBe(0);
	});
});

describe("the bucket count (row 4.11)", () => {
	const at = (i) => Uint8Array.of(11 + (i >> 16), (i >> 8) & 255, i & 255, 1);

	it("holds at most 65,536 buckets for 100,000 networks, and drops the oldest first", () => {
		const { limiter, take } = make();
		const first = at(0);
		run(take, 10, { address: first });
		expect(take({ address: first })).not.toBe("pass");
		for (let i = 1; i <= 100000; i++) take({ address: at(i) });
		expect(limiter.size()).toBe(65536);
		// The oldest bucket's debt is forgotten.
		expect(take({ address: first })).toBe("pass");
	});

	it("keeps a recently used bucket while older ones go", () => {
		const { limiter, take } = make();
		const busy = at(0);
		run(take, 10, { address: busy });
		for (let i = 1; i <= 40000; i++) take({ address: at(i) });
		expect(take({ address: busy })).not.toBe("pass");
		for (let i = 40001; i <= 80000; i++) take({ address: at(i) });
		expect(limiter.size()).toBe(65536);
		expect(take({ address: busy })).not.toBe("pass");
	});
});

describe("a clock that steps back", () => {
	it("does not take tokens away", () => {
		const clock = createClock({ now: 10000 });
		const limiter = createLimiter({ clock, policy: readPolicy({ rrl: { rate: 5, slip: 2 } }) });
		const args = { address: ADDRESS, limit: ANSWER, internal: false, cookie: "none", transport: "udp" };
		limiter.take(args);
		clock.advance(-5000);
		// 4 left after the first reply: 4 more pass if the step back cost nothing.
		expect([1, 2, 3, 4].map(() => limiter.take(args))).toEqual(["pass", "pass", "pass", "pass"]);
	});
});

describe("a clock that steps back and then catches up", () => {
	it("does not refill the same time twice", () => {
		const clock = createClock({ now: 10000 });
		const limiter = createLimiter({ clock, policy: readPolicy({ rrl: { rate: 5, slip: 2 } }) });
		const args = { address: ADDRESS, limit: ANSWER, internal: false, cookie: "none", transport: "udp" };
		limiter.take(args);
		clock.advance(-5000);
		for (let i = 0; i < 4; i++) limiter.take(args);
		clock.advance(5000);
		expect(limiter.take(args)).toBe("drop");
	});
});

describe("configure", () => {
	it("applies a new rate to the next query", () => {
		const { limiter, take } = make();
		run(take, 5);
		limiter.configure(readPolicy({ rrl: { rate: 1, slip: 2 } }));
		// The bucket is empty, and the new rate lets it hold at most 1: this reply is the first over.
		expect(take()).toBe("drop");
	});

	it("applies a new exempt list, and drops the buckets when rate becomes 0", () => {
		const { limiter, take } = make();
		run(take, 10);
		expect(take()).not.toBe("pass");
		limiter.configure(readPolicy({ rrl: { rate: 5, exempt: ["203.0.113.0/24"] } }));
		expect(take()).toBe("pass");
		limiter.configure(readPolicy({ rrl: { rate: 0 } }));
		expect(limiter.size()).toBe(0);
	});
});
