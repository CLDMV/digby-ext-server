/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/cookie.test.vitest.mjs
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
 * @fileoverview Server cookies (CLDMV/digby#13 slice S4, rows 4.1 to 4.5). The vectors are RFC 9018 appendix A.
 */

import { describe, expect, it } from "vitest";
import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createCookies } from "../../src/lib/engine/cookie.mjs";
import { createClock } from "../helpers/clock.mjs";

const bytes = (text) => Uint8Array.from(Buffer.from(text, "hex"));
const hex = (octets) => Buffer.from(octets).toString("hex");
const HOUR = 3600;
const KEY_A = "e5e973e5a6b2a43f48e7dc849e37bfcf";
const KEY_B = "445536bcd2513298075a5d379663c962";
const CLIENT = bytes("2464c4abcf10c957");
const ADDRESS = parseAddress("198.51.100.100");

/** `random` that hands out the given keys in order, then fails. */
const keys = (...list) => {
	const queue = list.map(bytes);
	return () => {
		if (queue.length === 0) throw new Error("no more keys");
		return queue.shift();
	};
};
const cookiesAt = (wall, ...secrets) => {
	const clock = createClock({ wall });
	return { clock, cookies: createCookies({ random: keys(...secrets), clock }) };
};

describe("server cookie vectors (row 4.1, RFC 9018 appendix A)", () => {
	it("A.1: IPv4", () => {
		const { cookies } = cookiesAt(0x5cf79f11, KEY_A);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		expect(hex(made)).toBe("010000005cf79f111f8130c3eee29480");
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("valid");
	});

	it("A.4: IPv6, with the old secret and with the new one", () => {
		const address = parseAddress("2001:db8:220:1:59de:d0f4:8769:82b8");
		const client = bytes("22681ab97d52c298");
		const old = cookiesAt(0x5cf7c579, "dd3bdf9344b678b185a6f5cb60fca715");
		expect(hex(old.cookies.make({ client, address }))).toBe("010000005cf7c57926556bd0934c72f8");
		const fresh = cookiesAt(0x5cf7c609, KEY_B);
		expect(hex(fresh.cookies.make({ client, address }))).toBe("010000005cf7c609a6bb79d16625507a");
	});
});

describe("how old a cookie may be (rows 4.2 and 4.3)", () => {
	const wall = 1_790_000_000;
	/** A cookie made at `wall + offset` seconds, checked at `wall`, with the same secret. */
	const checkedAhead = (offset, start = wall) => {
		const maker = cookiesAt(start + offset, KEY_A);
		const made = maker.cookies.make({ client: CLIENT, address: ADDRESS });
		const checker = cookiesAt(start, KEY_A);
		return checker.cookies.check({ client: CLIENT, server: made, address: ADDRESS });
	};

	it("accepts 59 minutes old and refuses 61", () => {
		const { clock, cookies } = cookiesAt(wall, KEY_A);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance(59 * 60 * 1000);
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("valid");
		clock.advance(2 * 60 * 1000);
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("invalid");
	});

	it("accepts exactly 1 hour old and refuses one second more", () => {
		const { clock, cookies } = cookiesAt(wall, KEY_A);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance(HOUR * 1000);
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("valid");
		clock.advance(1000);
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("invalid");
	});

	it("accepts 4 minutes ahead and refuses 6; 5 minutes is the edge", () => {
		expect(checkedAhead(4 * 60)).toBe("valid");
		expect(checkedAhead(5 * 60)).toBe("valid");
		expect(checkedAhead(5 * 60 + 1)).toBe("invalid");
		expect(checkedAhead(6 * 60)).toBe("invalid");
	});

	it("keeps working when the time wraps past 2^32 (row 4.3)", () => {
		const start = 2 ** 32 - 100;
		const { clock, cookies } = cookiesAt(start, KEY_A);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance(200 * 1000);
		expect(clock.wall()).toBe(2 ** 32 + 100);
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("valid");
		// And ahead across the wrap: made at 100 past the wrap, checked 100 before it.
		expect(checkedAhead(200, start)).toBe("valid");
		expect(checkedAhead(400, start)).toBe("invalid");
	});
});

describe("what makes a cookie invalid or absent (row 4.4)", () => {
	const setup = () => {
		const { clock, cookies } = cookiesAt(1_790_000_000, KEY_A);
		return { clock, cookies, made: cookies.make({ client: CLIENT, address: ADDRESS }) };
	};

	it("is invalid from another address", () => {
		const { cookies, made } = setup();
		expect(cookies.check({ client: CLIENT, server: made, address: parseAddress("198.51.100.101") })).toBe("invalid");
		expect(cookies.check({ client: CLIENT, server: made, address: parseAddress("2001:db8::1") })).toBe("invalid");
	});

	it("is invalid with any one bit changed, in the cookie or the client cookie", () => {
		const { cookies, made } = setup();
		for (let bit = 0; bit < 128; bit++) {
			const flipped = Uint8Array.from(made);
			flipped[bit >> 3] ^= 1 << (bit & 7);
			expect(cookies.check({ client: CLIENT, server: flipped, address: ADDRESS }), `bit ${bit}`).toBe("invalid");
		}
		for (let bit = 0; bit < 64; bit++) {
			const flipped = Uint8Array.from(CLIENT);
			flipped[bit >> 3] ^= 1 << (bit & 7);
			expect(cookies.check({ client: flipped, server: made, address: ADDRESS }), `client bit ${bit}`).toBe("invalid");
		}
	});

	it("is none for a client cookie alone", () => {
		const { cookies } = setup();
		expect(cookies.check({ client: CLIENT, server: null, address: ADDRESS })).toBe("none");
		expect(cookies.check({ client: CLIENT, address: ADDRESS })).toBe("none");
		expect(cookies.check({ client: null, server: null, address: ADDRESS })).toBe("none");
	});

	it("is invalid when the server cookie has the wrong length", () => {
		const { cookies, made } = setup();
		expect(cookies.check({ client: CLIENT, server: made.subarray(0, 8), address: ADDRESS })).toBe("invalid");
		expect(cookies.check({ client: CLIENT, server: new Uint8Array(32), address: ADDRESS })).toBe("invalid");
	});

	it("refuses a client cookie that is not 8 octets", () => {
		const { cookies, made } = setup();
		expect(cookies.check({ client: new Uint8Array(16), server: made, address: ADDRESS })).toBe("invalid");
		expect(cookies.check({ client: new Uint8Array(4), server: made, address: ADDRESS })).toBe("invalid");
		for (const client of [new Uint8Array(7), new Uint8Array(9), null, "2464c4abcf10c957"]) {
			let error = null;
			try {
				cookies.make({ client, address: ADDRESS });
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(Error);
			expect(error.code).toBe("BAD_COOKIE");
		}
	});

	it("is a new cookie for every call, with a fresh time", () => {
		const { clock, cookies, made } = setup();
		clock.advance(5000);
		const later = cookies.make({ client: CLIENT, address: ADDRESS });
		expect(hex(later)).not.toBe(hex(made));
		expect(later.length).toBe(16);
		expect(made[0]).toBe(1);
	});
});

describe("the secret (row 4.5)", () => {
	const DAY = 24 * HOUR;

	it("is replaced on the first use after 24 hours, and the old one stays good for another hour", () => {
		const { clock, cookies } = cookiesAt(1_790_000_000, KEY_A, KEY_B);
		// The secret is made on first use, so this starts its 24 hours.
		cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance((DAY - 600) * 1000);
		const old = cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance(600 * 1000);
		// First use after 24 hours: the replacement happens here, with no timer.
		expect(cookies.check({ client: CLIENT, server: old, address: ADDRESS })).toBe("valid");
		clock.advance(30 * 60 * 1000);
		expect(cookies.check({ client: CLIENT, server: old, address: ADDRESS })).toBe("valid");
		clock.advance(31 * 60 * 1000);
		expect(cookies.check({ client: CLIENT, server: old, address: ADDRESS })).toBe("invalid");
	});

	it("signs new cookies with the new secret", () => {
		const { clock, cookies } = cookiesAt(1_790_000_000, KEY_A, KEY_B);
		cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance((DAY + 1) * 1000);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		const other = createCookies({ random: keys(KEY_B), clock });
		expect(hex(other.make({ client: CLIENT, address: ADDRESS }))).toBe(hex(made));
	});

	it("keeps the secret for 23 hours 59 minutes", () => {
		const { clock, cookies } = cookiesAt(1_790_000_000, KEY_A);
		cookies.make({ client: CLIENT, address: ADDRESS });
		clock.advance((DAY - 60) * 1000);
		// No second key is available, so a replacement here would throw.
		const later = cookies.make({ client: CLIENT, address: ADDRESS });
		expect(cookies.check({ client: CLIENT, server: later, address: ADDRESS })).toBe("valid");
	});

	it("reset makes a new secret and forgets the old one", () => {
		const { cookies } = cookiesAt(1_790_000_000, KEY_A, KEY_B);
		const made = cookies.make({ client: CLIENT, address: ADDRESS });
		cookies.reset();
		expect(cookies.check({ client: CLIENT, server: made, address: ADDRESS })).toBe("invalid");
	});

	it("refuses a random source that does not return 16 octets", () => {
		const cookies = createCookies({ random: () => new Uint8Array(8), clock: createClock() });
		expect(() => cookies.make({ client: CLIENT, address: ADDRESS })).toThrow("16 octets");
		expect(() => cookies.make({ client: CLIENT, address: ADDRESS })).toThrow(expect.objectContaining({ code: "BAD_RANDOM", field: "random" }));
	});
});
