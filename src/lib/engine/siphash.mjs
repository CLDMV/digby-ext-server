/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/siphash.mjs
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
 * @fileoverview SipHash-2-4 (CLDMV/digby#13, section 7.6), for server cookies (RFC 9018). Each 64-bit word is held as two
 * 32-bit halves, so no BigInt is allocated per query.
 */

/** Read 4 octets little-endian as an unsigned 32-bit number. */
function word(bytes, at) {
	return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

/**
 * SipHash-2-4 of `bytes` under a 16-octet `key`.
 * @param {Uint8Array} key 16 octets
 * @param {Uint8Array} bytes the message
 * @returns {Uint8Array} 8 octets, the 64-bit result little-endian
 */
export function siphash(key, bytes) {
	if (!(key instanceof Uint8Array) || key.length !== 16) throw Object.assign(new Error("siphash: the key must be 16 octets"), { code: "BAD_KEY", field: "key" });
	// v[0..7] = v0 hi, v0 lo, v1 hi, v1 lo, v2 hi, v2 lo, v3 hi, v3 lo
	const k0l = word(key, 0);
	const k0h = word(key, 4);
	const k1l = word(key, 8);
	const k1h = word(key, 12);
	const v = new Uint32Array([
		(k0h ^ 0x736f6d65) >>> 0,
		(k0l ^ 0x70736575) >>> 0,
		(k1h ^ 0x646f7261) >>> 0,
		(k1l ^ 0x6e646f6d) >>> 0,
		(k0h ^ 0x6c796765) >>> 0,
		(k0l ^ 0x6e657261) >>> 0,
		(k1h ^ 0x74656462) >>> 0,
		(k1l ^ 0x79746573) >>> 0
	]);

	/** v[a] += v[b] as 64-bit words (a and b index the hi halves). */
	const add = (a, b) => {
		const lo = v[a + 1] + v[b + 1];
		v[a + 1] = lo >>> 0;
		v[a] = (v[a] + v[b] + (lo > 0xffffffff ? 1 : 0)) >>> 0;
	};
	/** v[a] = rotl(v[a], n) for n in 1..31. */
	const rot = (a, n) => {
		const h = v[a];
		const l = v[a + 1];
		v[a] = ((h << n) | (l >>> (32 - n))) >>> 0;
		v[a + 1] = ((l << n) | (h >>> (32 - n))) >>> 0;
	};
	/** v[a] = rotl(v[a], 32). */
	const swap = (a) => {
		const h = v[a];
		v[a] = v[a + 1];
		v[a + 1] = h;
	};
	/** v[a] ^= v[b]. */
	const xor = (a, b) => {
		v[a] ^= v[b];
		v[a + 1] ^= v[b + 1];
	};
	const round = () => {
		add(0, 2);
		rot(2, 13);
		xor(2, 0);
		swap(0);
		add(4, 6);
		rot(6, 16);
		xor(6, 4);
		add(0, 6);
		rot(6, 21);
		xor(6, 0);
		add(4, 2);
		rot(2, 17);
		xor(2, 4);
		swap(4);
	};
	/** Absorb one 64-bit message word given as its two halves. */
	const absorb = (hi, lo) => {
		v[6] ^= hi;
		v[7] ^= lo;
		round();
		round();
		v[0] ^= hi;
		v[1] ^= lo;
	};

	const whole = bytes.length - (bytes.length % 8);
	for (let at = 0; at < whole; at += 8) absorb(word(bytes, at + 4), word(bytes, at));
	// The last block: the remaining octets little-endian, the length in the top octet.
	let lo = 0;
	let hi = (bytes.length & 0xff) << 24;
	for (let i = bytes.length - 1; i >= whole; i--) {
		const at = i - whole;
		if (at < 4) lo |= bytes[i] << (at * 8);
		else hi |= bytes[i] << ((at - 4) * 8);
	}
	absorb(hi >>> 0, lo >>> 0);
	v[5] ^= 0xff;
	round();
	round();
	round();
	round();

	const out = new Uint8Array(8);
	const rh = (v[0] ^ v[2] ^ v[4] ^ v[6]) >>> 0;
	const rl = (v[1] ^ v[3] ^ v[5] ^ v[7]) >>> 0;
	for (let i = 0; i < 4; i++) {
		out[i] = (rl >>> (i * 8)) & 0xff;
		out[i + 4] = (rh >>> (i * 8)) & 0xff;
	}
	return out;
}
