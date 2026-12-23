/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/siphash.test.vitest.mjs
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
 * @fileoverview SipHash-2-4 (CLDMV/digby#13 slice S4): the published vectors, and a slow BigInt version of the algorithm
 * written here to compare every message length around the 8-octet block edges.
 */

import { describe, expect, it } from "vitest";
import { siphash } from "../../src/lib/engine/siphash.mjs";

const hex = (octets) => Buffer.from(octets).toString("hex");
const KEY = Uint8Array.from({ length: 16 }, (_, i) => i);
const M = (1n << 64n) - 1n;

/** A literal SipHash-2-4 on BigInt, from the paper. */
function reference(key, message) {
	const rotl = (x, b) => ((x << b) | (x >> (64n - b))) & M;
	const le = (bytes, at, count) => {
		let n = 0n;
		for (let i = count - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[at + i]);
		return n;
	};
	let v0 = le(key, 0, 8) ^ 0x736f6d6570736575n;
	let v1 = le(key, 8, 8) ^ 0x646f72616e646f6dn;
	let v2 = le(key, 0, 8) ^ 0x6c7967656e657261n;
	let v3 = le(key, 8, 8) ^ 0x7465646279746573n;
	const round = () => {
		v0 = (v0 + v1) & M;
		v1 = rotl(v1, 13n) ^ v0;
		v0 = rotl(v0, 32n);
		v2 = (v2 + v3) & M;
		v3 = rotl(v3, 16n) ^ v2;
		v0 = (v0 + v3) & M;
		v3 = rotl(v3, 21n) ^ v0;
		v2 = (v2 + v1) & M;
		v1 = rotl(v1, 17n) ^ v2;
		v2 = rotl(v2, 32n);
	};
	const whole = message.length - (message.length % 8);
	for (let at = 0; at < whole; at += 8) {
		const m = le(message, at, 8);
		v3 ^= m;
		round();
		round();
		v0 ^= m;
	}
	const last = le(message, whole, message.length - whole) | (BigInt(message.length & 0xff) << 56n);
	v3 ^= last;
	round();
	round();
	v0 ^= last;
	v2 ^= 0xffn;
	for (let i = 0; i < 4; i++) round();
	const out = v0 ^ v1 ^ v2 ^ v3;
	const bytes = new Uint8Array(8);
	for (let i = 0; i < 8; i++) bytes[i] = Number((out >> BigInt(i * 8)) & 0xffn);
	return bytes;
}

describe("siphash (src/lib/engine/siphash.mjs)", () => {
	it("matches the published vectors for the key 00..0f", () => {
		expect(hex(siphash(KEY, new Uint8Array(0)))).toBe("310e0edd47db6f72");
		expect(hex(siphash(KEY, Uint8Array.from({ length: 15 }, (_, i) => i)))).toBe("e545be4961ca29a1");
	});

	it("matches the literal BigInt version for every length from 0 to 70", () => {
		for (let length = 0; length <= 70; length++) {
			const message = Uint8Array.from({ length }, (_, i) => (i * 37 + length * 11) & 0xff);
			const key = Uint8Array.from({ length: 16 }, (_, i) => (i * 29 + length) & 0xff);
			expect(hex(siphash(key, message))).toBe(hex(reference(key, message)));
		}
	});

	it("refuses a key that is not 16 octets", () => {
		expect(() => siphash(new Uint8Array(15), new Uint8Array(1))).toThrow("16 octets");
		expect(() => siphash([], new Uint8Array(1))).toThrow("16 octets");
		expect(() => siphash(new Uint8Array(15), new Uint8Array(1))).toThrow(expect.objectContaining({ code: "BAD_KEY", field: "key" }));
	});
});
