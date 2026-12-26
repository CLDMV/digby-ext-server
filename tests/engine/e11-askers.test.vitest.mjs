/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e11-askers.test.vitest.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The list of who asks, on its own (CLDMV/digby#113): the window of ten minutes, the limits, the change of the views
 * and this machine's networks. Rows A5, A8, A11 and A14 to A20 of the brief.
 */

import { describe, expect, it } from "vitest";
import { askersEnv, HOME, MINUTE, NOREC, PUBLIC, SHUT, viewsOf } from "../helpers/askers-env.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";

const DAY = 24 * 60 * MINUTE;
const outside = () => viewsOf(() => SHUT, 2);
/** The n-th of many addresses of the home network. */
const many = (n) => `10.0.${20 + (n >> 8)}.${n & 255}`;

describe("the list of strangers", () => {
	it("A5 holds 64 of 100, the ones with the most questions first", async () => {
		const env = await askersEnv({ views: viewsOf(() => SHUT) });
		for (let n = 1; n <= 100; n++) {
			env.ask(many(n), n);
			env.turn(many(n));
		}
		const list = env.askers.strangers();
		expect(list.map((one) => one.asked)).toEqual(Array.from({ length: 64 }, (_, i) => 100 - i));
		expect(list[0]).toEqual({ address: many(100), listener: "lan", asked: 100, refused: true, reason: "outside", since: expect.any(Number) });
		expect(env.askers.size()).toEqual({ kept: 100, missed: 0 });
	});

	it("A8 doesn't name 51 questions that are never more than 50 in ten minutes", async () => {
		const env = await askersEnv({ views: viewsOf(() => PUBLIC) });
		env.ask("10.0.10.1", 26);
		env.clock.advance(10 * MINUTE);
		env.ask("10.0.10.1", 25);
		expect(env.named()).toEqual([]);
		env.clock.advance(9 * MINUTE);
		env.ask("10.0.10.1", 26);
		expect(env.askers.strangers()).toMatchObject([{ asked: 51 }]);
	});

	it("A11 keeps a stranger for a day after its last question, with the time it became one", async () => {
		const env = await askersEnv({ views: viewsOf(() => SHUT) });
		env.ask("10.0.10.1");
		env.turn("10.0.10.1");
		const [first] = env.askers.strangers();
		expect(first.since).toBe(env.clock.wall());
		env.clock.advance(DAY - MINUTE);
		expect(env.askers.strangers()).toEqual([{ ...first, asked: 0 }]);
		env.clock.advance(MINUTE);
		expect(env.askers.strangers()).toEqual([]);
		// a question after that starts again, and nothing of the refusal is left
		env.ask("10.0.10.1");
		expect(env.named()).toEqual([]);
	});

	it("A14 keeps one address on two listeners apart", async () => {
		const env = await askersEnv({ views: viewsOf(() => SHUT) });
		for (const listener of ["lan", "guest", null]) {
			env.ask("10.0.10.1", 1, listener);
			env.turn("10.0.10.1", listener);
		}
		expect(env.askers.strangers().map((one) => one.listener).sort()).toEqual(["guest", "lan", null].sort());
		expect(env.askers.size().kept).toBe(3);
	});
});

describe("this machine's own networks", () => {
	it("A15 counts a client in one as near, and reads them again after a minute", async () => {
		const { createNear } = await import("../../src/lib/engine/near.mjs");
		const clock = createClock();
		let networks = [{ address: "2001:db8:0:1::1", prefix: "64" }, { address: "null", prefix: undefined }];
		let broken = false;
		const near = createNear({
			standard: (octets) => wire.address.standard(octets),
			own: () => {
				if (broken) throw new Error("no interfaces");
				return networks;
			},
			clock
		});
		const env = await askersEnv({ views: viewsOf(() => SHUT), near });
		env.ask("2001:db8:0:1::5");
		env.turn("2001:db8:0:1::5");
		expect(env.named()).toEqual(["2001:db8:0:1:0:0:0:5"]);

		networks = [{ address: "2001:db8:0:2::1", prefix: "64" }];
		clock.advance(30_000);
		env.ask("2001:db8:0:1::7");
		expect(env.askers.size().kept).toBe(2);
		clock.advance(2 * MINUTE);
		env.ask("2001:db8:0:1::6");
		env.turn("2001:db8:0:1::6");
		expect(env.askers.size().kept).toBe(2);
		env.ask("2001:db8:0:2::6");
		expect(env.askers.size().kept).toBe(3);

		// a reading that fails leaves the one before it
		broken = true;
		clock.advance(2 * MINUTE);
		env.ask("2001:db8:0:2::8");
		expect(env.askers.size().kept).toBe(4);
		// a private address needs no network of the machine
		env.ask("10.0.10.1");
		expect(env.askers.size().kept).toBe(5);
	});

	it("A15 gives the machine's networks in a form that can be read", async () => {
		const { machineNetworks } = await import("../../src/lib/askers-now.mjs");
		const { parseRange } = await import("../../src/lib/engine/address.mjs");
		const read = machineNetworks().map(({ address, prefix }) => parseRange(`${address}/${prefix}`));
		expect(read.filter((range) => range !== null && range.octets[0] === 127 && range.bits === 8)).toHaveLength(1);
	});
});

describe("a full table", () => {
	it("A16 lets the quiet ones go, at most once a minute, and never holds more than 1,024", async () => {
		const env = await askersEnv();
		for (let n = 0; n < 1024; n++) env.ask(many(n));
		env.clock.advance(11 * MINUTE);
		env.ask("10.0.10.1");
		expect(env.askers.size()).toEqual({ kept: 1, missed: 0 });
		for (let n = 1024; n < 2047; n++) env.ask(many(n));
		expect(env.askers.size()).toEqual({ kept: 1024, missed: 0 });
		env.ask("10.0.10.2");
		expect(env.askers.size()).toEqual({ kept: 1024, missed: 1 });
		env.clock.advance(MINUTE);
		env.ask("10.0.10.2");
		expect(env.askers.size()).toEqual({ kept: 513, missed: 1 });
	});

	it("A17 keeps the one with the most questions, however long it is there", async () => {
		const env = await askersEnv({ views: viewsOf(() => PUBLIC) });
		env.ask("10.0.10.1", 60);
		env.clock.advance(MINUTE);
		for (let n = 0; n < 1023; n++) {
			env.ask(many(n));
			env.turn(many(n));
		}
		env.clock.advance(MINUTE);
		env.ask("10.0.10.2");
		expect(env.askers.size()).toEqual({ kept: 513, missed: 0 });
		expect(env.askers.strangers()[0]).toMatchObject({ address: "10.0.10.1", asked: 60 });
	});

	it("A17 a burst pushes off neither a device that has been here for hours nor the router refused before it", async () => {
		const [router, device] = ["10.0.10.1", "10.0.10.2"];
		const env = await askersEnv({ views: viewsOf((address) => (address === device ? HOME : SHUT)) });
		env.ask(router);
		env.turn(router);
		for (let hour = 0; hour < 4; hour++) {
			env.ask(device);
			env.clock.advance(hour < 3 ? 60 * MINUTE : 5 * MINUTE);
		}
		for (let n = 0; n < 1022; n++) {
			env.ask(many(n), 2);
			env.turn(many(n));
		}
		expect(env.askers.size()).toEqual({ kept: 1024, missed: 0 });
		env.ask(many(1022));
		expect(env.askers.size()).toEqual({ kept: 513, missed: 0 });
		// everybody else inside, so the router is seen however little it asked
		env.held.views = viewsOf((address) => (address === router ? SHUT : HOME), 2);
		expect(env.askers.strangers()).toMatchObject([{ address: router, asked: 0, refused: true }]);
		// the device still has its entry: another question makes none
		env.ask(device);
		expect(env.askers.size().kept).toBe(513);
	});

	it("A17 holds a place for 64 strangers and no more", async () => {
		const env = await askersEnv({ views: viewsOf((address) => (address.startsWith("10.0.20.") && Number(address.slice(8)) < 70 ? SHUT : HOME)) });
		for (let n = 0; n < 70; n++) {
			env.ask(many(n));
			env.turn(many(n));
			env.clock.advance(1000);
		}
		env.clock.advance(60 * MINUTE);
		for (let n = 70; n < 1024; n++) env.ask(many(n));
		env.ask("10.0.10.1");
		expect(env.askers.size()).toEqual({ kept: 513, missed: 0 });
		expect(env.named().sort()).toEqual(Array.from({ length: 64 }, (_, n) => many(n)).sort());
	});

	it("A17 holds that place for a day", async () => {
		for (const [silent, kept] of [
			[DAY - MINUTE, 65],
			[DAY, 1]
		]) {
			const env = await askersEnv({ views: viewsOf(() => SHUT) });
			for (let n = 0; n < 1024; n++) {
				env.ask(many(n));
				env.turn(many(n));
			}
			env.clock.advance(silent);
			env.ask("10.0.10.1");
			expect(env.askers.size()).toEqual({ kept, missed: 0 });
		}
	});

	it("A17 among those that came in the same ten minutes the busiest stay", async () => {
		const env = await askersEnv();
		env.ask("10.0.10.1", 60);
		env.clock.advance(MINUTE);
		for (let n = 0; n < 1023; n++) env.ask(many(n));
		env.ask("10.0.10.2");
		expect(env.askers.size()).toEqual({ kept: 513, missed: 0 });
		expect(env.askers.leaving(() => PUBLIC)).toMatchObject([{ address: "10.0.10.1", asked: 60 }]);
	});
});

describe("what would leave under another classifier", () => {
	const away = () => ({ ...PUBLIC });

	it("A18 names the busy ones, public addresses too, and changes nothing", async () => {
		const env = await askersEnv();
		env.ask("10.0.10.1", 60);
		env.ask("10.0.10.2", 40);
		env.ask("203.0.113.9", 61);
		const before = env.askers.strangers();
		const home = { view: "home", internal: true, recursion: true };
		const public_ = { view: "public", internal: false, recursion: true };
		expect(env.askers.leaving(away)).toEqual([
			{ address: "203.0.113.9", listener: "lan", asked: 61, before: home, after: public_ },
			{ address: "10.0.10.1", listener: "lan", asked: 60, before: home, after: public_ }
		]);
		expect(env.askers.leaving(() => NOREC).map((one) => one.address)).toEqual(["203.0.113.9", "10.0.10.1"]);
		expect(env.askers.leaving(() => HOME)).toEqual([]);
		expect(env.askers.strangers()).toEqual(before);
	});

	it("A18 gives 64 at most", async () => {
		const env = await askersEnv();
		for (let n = 0; n < 70; n++) env.ask(many(n), 51 + n);
		expect(env.askers.leaving(away).map((one) => one.asked)).toEqual(Array.from({ length: 64 }, (_, i) => 120 - i));
	});

	it("A18 names a device that leaves behind 64 busier ones that stay", async () => {
		const env = await askersEnv();
		for (let n = 0; n < 70; n++) env.ask(many(n), 51 + n);
		expect(env.askers.leaving((address) => (address === many(0) ? PUBLIC : HOME))).toMatchObject([{ address: many(0), asked: 51 }]);
	});

	it("A19 throws what the classifier throws; a new snapshot that throws for one leaves that one where it was", async () => {
		const env = await askersEnv();
		env.ask("10.0.10.1", 60);
		env.ask("10.0.10.2", 60);
		expect(() =>
			env.askers.leaving(() => {
				throw new Error("no classifier");
			})
		).toThrow("no classifier");
		expect(() => env.askers.leaving(() => null)).toThrow("classify gave no view");
		env.held.views = viewsOf((address) => {
			if (address === "10.0.10.1") throw new Error("not this one");
			return SHUT;
		}, 2);
		expect(env.named()).toEqual(["10.0.10.2"]);
		expect(env.askers.leaving(away).map((one) => one.address)).toEqual(["10.0.10.1"]);
	});

	it("A20 does nothing while there is no snapshot", async () => {
		const env = await askersEnv({ views: null });
		expect(env.askers.strangers()).toEqual([]);
		expect(env.askers.leaving(away)).toEqual([]);
		env.ask("10.0.10.1", 60);
		env.turn("10.0.10.1");
		let classified = 0;
		const home = viewsOf(() => {
			classified++;
			return HOME;
		});
		env.held.views = home;
		expect(env.named()).toEqual([]);
		expect(classified).toBe(1);
		env.held.views = null;
		expect(env.named()).toEqual([]);
		// the one that was there before is no new snapshot
		env.held.views = home;
		expect(env.named()).toEqual([]);
		expect(classified).toBe(1);
		env.held.views = outside();
		expect(env.named()).toEqual(["10.0.10.1"]);
	});
});
