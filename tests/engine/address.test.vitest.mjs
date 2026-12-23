/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/address.test.vitest.mjs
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
 * @fileoverview Addresses, ranges and networks as octets (CLDMV/digby#13 slice S4, rows 4.9 and 4.15).
 */

import { describe, expect, it } from "vitest";
import { inRange, network, parseAddress, parseRange } from "../../src/lib/engine/address.mjs";

const hex = (octets) => (octets === null ? null : Buffer.from(octets).toString("hex"));

describe("parseAddress (row 4.15)", () => {
	const good = [
		["0.0.0.0", "00000000"],
		["10.0.10.5", "0a000a05"],
		["255.255.255.255", "ffffffff"],
		["203.0.113.7", "cb007107"],
		["198.51.100.100", "c6336464"],
		["::", "00000000000000000000000000000000"],
		["::1", "00000000000000000000000000000001"],
		["1::", "00010000000000000000000000000000"],
		["2001:db8::1", "20010db8000000000000000000000001"],
		["2001:DB8::A", "20010db8" + "00000000000000000000" + "000a"],
		["2001:db8:220:1:59de:d0f4:8769:82b8", "20010db802200001" + "59ded0f4876982b8"],
		["1:2:3:4:5:6:7:8", "00010002000300040005000600070008"],
		["1:2:3:4:5:6:7::", "00010002000300040005000600070000"],
		["1:2:3:4:5:6:1.2.3.4", "00010002000300040005000601020304"],
		["::10.0.10.5", "000000000000000000000000" + "0a000a05"],
		["::ffff:10.0.10.5", "0a000a05"],
		["::ffff:0a00:0a05", "0a000a05"],
		["::FFFF:10.0.10.5", "0a000a05"],
		["::ffff:0:0", "00000000"],
		["fe80::1%eth0", "fe800000000000000000000000000001"]
	];
	for (const [text, expected] of good) {
		it(`reads ${text}`, () => {
			expect(hex(parseAddress(text))).toBe(expected);
		});
	}

	const bad = [
		"",
		"1.2.3",
		"1.2.3.4.5",
		"01.2.3.4",
		"1.2.3.04",
		"256.1.1.1",
		"1.2.3.",
		".1.2.3",
		"1..2.3",
		"1.2.3.4 ",
		"-1.2.3.4",
		"a.b.c.d",
		"1.2.3.4%eth0",
		"1::2::3",
		"12345::",
		"1:2:3:4:5:6:7:8:9",
		"1:2:3:4:5:6:7",
		":1:2:3:4:5:6:7",
		"g::1",
		"1:::2",
		"::ffff:1.2.3",
		"1:2:3:4:5:6:7:1.2.3.4",
		"fe80::1%",
		"fe80::1% eth0",
		"::%%",
		"fe80::1%eth/0"
	];
	for (const text of bad) {
		it(`refuses ${JSON.stringify(text)}`, () => {
			expect(parseAddress(text)).toBeNull();
		});
	}

	it("refuses something that is not a string", () => {
		expect(parseAddress(undefined)).toBeNull();
		expect(parseAddress(null)).toBeNull();
		expect(parseAddress(4)).toBeNull();
		expect(parseAddress(Uint8Array.of(1, 2, 3, 4))).toBeNull();
	});

	it("gives 4 octets for IPv4 and for a mapped address, 16 for the rest", () => {
		expect(parseAddress("10.0.10.5").length).toBe(4);
		expect(parseAddress("::ffff:10.0.10.5").length).toBe(4);
		expect(parseAddress("::10.0.10.5").length).toBe(16);
		expect(parseAddress("2001:db8::1").length).toBe(16);
	});
});

describe("network (row 4.9)", () => {
	const key = (text) => network(parseAddress(text));

	it("shares a key inside one /24 and separates different /24s", () => {
		expect(key("10.0.10.5")).toBe(key("10.0.10.200"));
		expect(key("10.0.10.5")).not.toBe(key("10.0.11.5"));
		expect(key("10.0.10.5")).not.toBe(key("10.1.10.5"));
	});

	it("shares a key inside one /56 and separates different /56s", () => {
		expect(key("2001:db8:0:1::1")).toBe(key("2001:db8:0:ff:aaaa::2"));
		expect(key("2001:db8:0:1::1")).not.toBe(key("2001:db8:0:100::1"));
		expect(key("2001:db8:0:1::1")).not.toBe(key("2001:db9:0:1::1"));
	});

	it("treats a mapped address as its IPv4 address", () => {
		expect(key("::ffff:10.0.10.5")).toBe(key("10.0.10.5"));
		const raw = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 10, 0, 10, 5]);
		expect(network(raw)).toBe(key("10.0.10.5"));
	});

	it("never gives an IPv4 and an IPv6 address the same key", () => {
		expect(key("10.0.10.5")).not.toBe(key("::10.0.10.5"));
	});
});

describe("parseRange and inRange", () => {
	it("reads a network and clears the bits past the prefix", () => {
		expect(hex(parseRange("10.0.10.77/24").octets)).toBe("0a000a00");
		expect(parseRange("10.0.10.77/24").bits).toBe(24);
		expect(hex(parseRange("10.0.10.77/20").octets)).toBe("0a000000");
		expect(hex(parseRange("2001:db8:1:2::/56").octets)).toBe("20010db8000100" + "000000000000000000");
	});

	it("reads a single address as a host range", () => {
		expect(parseRange("10.0.10.5").bits).toBe(32);
		expect(parseRange("2001:db8::1").bits).toBe(128);
		expect(parseRange("10.0.10.5/0").bits).toBe(0);
	});

	it("refuses what is not a range", () => {
		for (const text of ["", "/24", "10.0.10.0/", "10.0.10.0/33", "10.0.10.0/-1", "10.0.10.0/08", "10.0.10.0/24/1", "10.0.10/24", "2001:db8::/129", "x/8"]) {
			expect(parseRange(text), text).toBeNull();
		}
		expect(parseRange(5)).toBeNull();
	});

	it("turns a mapped range of 96 bits or more into the IPv4 range", () => {
		expect(parseRange("::ffff:10.0.10.0/120")).toEqual({ octets: Uint8Array.of(10, 0, 10, 0), bits: 24 });
		expect(parseRange("::ffff:10.0.10.5").bits).toBe(32);
		const wide = parseRange("::ffff:0:0/80");
		expect(wide.octets.length).toBe(16);
		expect(wide.bits).toBe(80);
	});

	it("tests membership, with the prefix edge and the other family", () => {
		const lan = parseRange("10.0.10.0/24");
		expect(inRange(parseAddress("10.0.10.0"), lan)).toBe(true);
		expect(inRange(parseAddress("10.0.10.255"), lan)).toBe(true);
		expect(inRange(parseAddress("10.0.11.0"), lan)).toBe(false);
		expect(inRange(parseAddress("2001:db8::1"), lan)).toBe(false);
		const odd = parseRange("10.0.10.128/25");
		expect(inRange(parseAddress("10.0.10.200"), odd)).toBe(true);
		expect(inRange(parseAddress("10.0.10.100"), odd)).toBe(false);
		const six = parseRange("2001:db8:0:100::/56");
		expect(inRange(parseAddress("2001:db8:0:200::5"), six)).toBe(false);
		expect(inRange(parseAddress("2001:db8:0:1ff::5"), six)).toBe(true);
		expect(inRange(parseAddress("2001:db8:0:100::5"), parseRange("2001:db8:0:100::/64"))).toBe(true);
		expect(inRange(parseAddress("2001:db8:0:1::5"), parseRange("2001:db8::/32"))).toBe(true);
		expect(inRange(parseAddress("203.0.113.9"), parseRange("0.0.0.0/0"))).toBe(true);
		expect(inRange(parseAddress("::ffff:10.0.10.5"), lan)).toBe(true);
	});
});
