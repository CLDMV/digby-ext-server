/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/cookie-clock-step.test.vitest.mjs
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
 * @fileoverview The old cookie secret after the clock steps back (CLDMV/digby#13 slice S4, leftover). The old secret is good for one hour either side of the replacement time, not for up to 25 hours.
 */

import { describe, expect, it } from "vitest";
import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createCookies } from "../../src/lib/engine/cookie.mjs";

const bytes = (text) => Uint8Array.from(Buffer.from(text, "hex"));
const HOUR = 3600;
const DAY = 24 * HOUR;
const START = 1_790_000_000;
const KEY_A = "e5e973e5a6b2a43f48e7dc849e37bfcf";
const KEY_B = "445536bcd2513298075a5d379663c962";
const CLIENT = bytes("2464c4abcf10c957");
const ADDRESS = parseAddress("198.51.100.100");

/** A cookie maker whose clock the test sets, and which hands out the given keys in order. */
const maker = (...secrets) => {
	const queue = secrets.map(bytes);
	const time = { wall: START };
	const cookies = createCookies({ random: () => queue.shift(), clock: { wall: () => time.wall } });
	return { time, cookies };
};

/** A cookie signed with KEY_A at the given time, as the first secret would have made it. */
const oldCookie = (wall) => {
	const time = { wall };
	return createCookies({ random: () => bytes(KEY_A), clock: { wall: () => time.wall } }).make({ client: CLIENT, address: ADDRESS });
};

/** Replace the secret at START + 24 hours, then return the maker. */
const replaced = () => {
	const made = maker(KEY_A, KEY_B);
	made.cookies.make({ client: CLIENT, address: ADDRESS });
	made.time.wall = START + DAY;
	made.cookies.make({ client: CLIENT, address: ADDRESS });
	return made;
};

describe("old secret after the clock steps back", () => {
	it("is not accepted after a 2-hour step back, with a cookie that has a fresh time", () => {
		const { time, cookies } = replaced();
		time.wall = START + DAY - 2 * HOUR;
		const server = oldCookie(time.wall);
		expect(cookies.check({ client: CLIENT, server, address: ADDRESS })).toBe("invalid");
	});

	it("is still accepted after a 30-minute step back", () => {
		const { time, cookies } = replaced();
		time.wall = START + DAY - 30 * 60;
		const server = oldCookie(time.wall);
		expect(cookies.check({ client: CLIENT, server, address: ADDRESS })).toBe("valid");
	});

	it("is accepted up to exactly one hour from the replacement, either way, and not one second more", () => {
		for (const [offset, verdict] of [[HOUR, "valid"], [HOUR + 1, "invalid"], [-HOUR, "valid"], [-HOUR - 1, "invalid"]]) {
			const { time, cookies } = replaced();
			time.wall = START + DAY + offset;
			expect(cookies.check({ client: CLIENT, server: oldCookie(time.wall), address: ADDRESS }), `${offset} s`).toBe(verdict);
		}
	});

	it("is not accepted after a step back of just under 24 hours, nor once the clock is right again", () => {
		const { time, cookies } = replaced();
		time.wall = START + 1;
		expect(cookies.check({ client: CLIENT, server: oldCookie(time.wall), address: ADDRESS })).toBe("invalid");
		time.wall = START + DAY;
		expect(cookies.check({ client: CLIENT, server: oldCookie(time.wall), address: ADDRESS })).toBe("invalid");
	});
});
