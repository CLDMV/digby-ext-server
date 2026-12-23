/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/header.test.vitest.mjs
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
 * @fileoverview S2 rows 2.14: reading and writing the 12-octet header.
 */

import { describe, expect, it } from "vitest";
import { readHeader, writeHeader } from "../../src/lib/engine/header.mjs";

const FLAGS = { qr: 0x8000, aa: 0x0400, tc: 0x0200, rd: 0x0100, ra: 0x0080, ad: 0x0020, cd: 0x0010 };

function withWord(word) {
	const bytes = new Uint8Array(12);
	bytes[2] = word >> 8;
	bytes[3] = word & 0xff;
	return bytes;
}

describe("S2 header", () => {
	it("2.14 readHeader returns null under 12 octets", () => {
		expect(readHeader(new Uint8Array(11))).toBeNull();
		expect(readHeader(new Uint8Array(0))).toBeNull();
		expect(readHeader(new Uint8Array(12))).not.toBeNull();
	});

	it("2.14 each flag set alone shows only that flag", () => {
		for (const [name, bit] of Object.entries(FLAGS)) {
			const h = readHeader(withWord(bit));
			for (const other of Object.keys(FLAGS)) expect(h[other], `${name} alone, ${other}`).toBe(other === name);
			expect(h.opcode).toBe(0);
			expect(h.rcode).toBe(0);
		}
	});

	it("2.14 the Z bit is not a flag, and opcode and rcode are read from their own bits", () => {
		const z = readHeader(withWord(0x0040));
		for (const name of Object.keys(FLAGS)) expect(z[name]).toBe(false);
		expect(readHeader(withWord(0x7800)).opcode).toBe(15);
		expect(readHeader(withWord(0x000f)).rcode).toBe(15);
	});

	it("2.14 the id and the four counts are read", () => {
		const bytes = new Uint8Array([0xab, 0xcd, 0, 0, 0, 1, 0, 2, 0, 3, 0x01, 0x04]);
		expect(readHeader(bytes)).toEqual({
			id: 0xabcd,
			qr: false,
			opcode: 0,
			aa: false,
			tc: false,
			rd: false,
			ra: false,
			ad: false,
			cd: false,
			rcode: 0,
			counts: { question: 1, answer: 2, authority: 3, additional: 260 }
		});
	});

	it("writeHeader writes in place and reads back the same", () => {
		const header = {
			id: 0x0102,
			qr: true,
			opcode: 4,
			aa: true,
			tc: false,
			rd: true,
			ra: true,
			ad: true,
			cd: true,
			rcode: 9,
			counts: { question: 1, answer: 5, authority: 6, additional: 7 }
		};
		const bytes = new Uint8Array(20).fill(0xee);
		const out = writeHeader(bytes, header);
		expect(readHeader(bytes)).toEqual(header);
		expect(bytes.subarray(12).every((v) => v === 0xee)).toBe(true);
		expect(out === undefined || out === bytes).toBe(true);
	});

	it("writeHeader without counts leaves the counts as they are", () => {
		const bytes = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 2, 0, 3, 0, 4]);
		writeHeader(bytes, { id: 7, qr: true, opcode: 0, aa: false, tc: false, rd: false, ra: false, ad: false, cd: false, rcode: 3 });
		expect(readHeader(bytes).counts).toEqual({ question: 1, answer: 2, authority: 3, additional: 4 });
		expect(readHeader(bytes).rcode).toBe(3);
	});

	it("writeHeader keeps only the low four bits of an extended rcode", () => {
		const bytes = new Uint8Array(12);
		writeHeader(bytes, { id: 1, qr: true, rcode: 16 });
		expect(readHeader(bytes).rcode).toBe(0);
		writeHeader(bytes, { id: 1, qr: true, rcode: 0x13 });
		expect(readHeader(bytes).rcode).toBe(3);
	});
});
