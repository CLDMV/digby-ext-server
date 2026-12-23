/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/cookie-rfc9018.test.vitest.mjs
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
 * @fileoverview Server cookie checks added in fix round 1 (CLDMV/digby#13 slice S4): reserved octets that are not zero
 * (RFC 9018 section 4.2 and appendix A.3), the client cookie length, the old secret, and a clock that was far off.
 */

import { describe, expect, it } from "vitest";
import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createCookies } from "../../src/lib/engine/cookie.mjs";
import { siphash } from "../../src/lib/engine/siphash.mjs";

const bytes = (text) => Uint8Array.from(Buffer.from(text, "hex"));
const KEY_A = bytes("e5e973e5a6b2a43f48e7dc849e37bfcf");
const KEY_B = bytes("445536bcd2513298075a5d379663c962");
const CLIENT = bytes("2464c4abcf10c957");
const ADDRESS = parseAddress("198.51.100.100");
const DAY = 24 * 3600;

/** Cookies on a clock the test moves by setting `.wall`. `.used` counts the keys taken. */
const at = (start, ...keys) => {
	const state = { wall: start, used: 0 };
	state.cookies = createCookies({
		random: () => {
			state.used++;
			if (keys.length === 0) throw new Error("no more keys");
			return keys.shift();
		},
		clock: { wall: () => state.wall }
	});
	return state;
};

describe("reserved octets (RFC 9018 section 4.2)", () => {
	it("A.3: a cookie with the reserved octets set is valid, the hash taken over what was received", () => {
		// The RFC's own reply time makes this cookie 1 h 52 min old, over our limit, so the test clock sits 60 s after its time.
		const state = at(0x5cf78f71 + 60, KEY_A);
		const server = bytes("01abcdef5cf78f71a314227b6679ebf5");
		const client = bytes("fc93fc62807ddb86");
		const address = parseAddress("203.0.113.203");
		expect(state.cookies.check({ client, server, address })).toBe("valid");
		// A changed reserved octet is a different hash input, so it is invalid.
		const changed = Uint8Array.from(server);
		changed[2] ^= 1;
		expect(state.cookies.check({ client, server: changed, address })).toBe("invalid");
	});
});

describe("the client cookie length", () => {
	it("refuses 8 more octets after the right 8, and a long one", () => {
		const state = at(1.79e9, KEY_A);
		const server = state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.cookies.check({ client: CLIENT, server, address: ADDRESS })).toBe("valid");
		expect(state.cookies.check({ client: Uint8Array.from([...CLIENT, 1, 2, 3, 4, 5, 6, 7, 8]), server, address: ADDRESS })).toBe("invalid");
		expect(state.cookies.check({ client: new Uint8Array(64), server, address: ADDRESS })).toBe("invalid");
	});
});

describe("the old secret", () => {
	it("is refused 61 minutes after the change, for a cookie signed with it and a fresh time", () => {
		const state = at(1.79e9, KEY_A, KEY_B);
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		state.wall += DAY;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		const signedWithOld = () => {
			const head = bytes("01000000" + state.wall.toString(16).padStart(8, "0"));
			return Uint8Array.from([...head, ...siphash(KEY_A, Uint8Array.from([...CLIENT, ...head, ...ADDRESS]))]);
		};
		state.wall += 1800;
		expect(state.cookies.check({ client: CLIENT, server: signedWithOld(), address: ADDRESS })).toBe("valid");
		state.wall += 1860;
		expect(state.cookies.check({ client: CLIENT, server: signedWithOld(), address: ADDRESS })).toBe("invalid");
	});
});

describe("a clock that was far off", () => {
	it("replaces the secret 24 hours after the time it was made, when the clock was ten years ahead and was put right", () => {
		const state = at(1.79e9 + 10 * 365 * DAY, KEY_A, KEY_B, KEY_A, KEY_B);
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(1);
		state.wall = 1.79e9;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(2);
		state.wall += DAY - 1;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(2);
		state.wall += 1;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(3);
	});

	it("replaces it when the clock goes back 24 hours, and keeps it for 23 hours 59 minutes 59 seconds", () => {
		const state = at(1.79e9, KEY_A, KEY_B);
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		state.wall -= DAY - 1;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(1);
		state.wall -= 1;
		state.cookies.make({ client: CLIENT, address: ADDRESS });
		expect(state.used).toBe(2);
	});
});
