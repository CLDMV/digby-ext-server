/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/header.mjs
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
 * @fileoverview Reading and writing the 12-octet message header (RFC 1035 section 4.1.1, with AD and CD from RFC 4035).
 */

/**
 * Read a header.
 * @param {Uint8Array} bytes
 * @returns {{ id: number, qr: boolean, opcode: number, aa: boolean, tc: boolean, rd: boolean, ra: boolean, ad: boolean, cd: boolean, rcode: number, counts: { question: number, answer: number, authority: number, additional: number } } | null} null under 12 octets. `rcode` is the low four bits only.
 */
export function readHeader(bytes) {
	if (bytes.length < 12) return null;
	const word = (bytes[2] << 8) | bytes[3];
	return {
		id: (bytes[0] << 8) | bytes[1],
		qr: (word & 0x8000) !== 0,
		opcode: (word >>> 11) & 0xf,
		aa: (word & 0x0400) !== 0,
		tc: (word & 0x0200) !== 0,
		rd: (word & 0x0100) !== 0,
		ra: (word & 0x0080) !== 0,
		ad: (word & 0x0020) !== 0,
		cd: (word & 0x0010) !== 0,
		rcode: word & 0xf,
		counts: {
			question: (bytes[4] << 8) | bytes[5],
			answer: (bytes[6] << 8) | bytes[7],
			authority: (bytes[8] << 8) | bytes[9],
			additional: (bytes[10] << 8) | bytes[11]
		}
	};
}

/**
 * Write a header in place. The counts are written only when the header has them. A missing flag is false and a missing
 * opcode is 0; only the low four bits of `rcode` are written (the rest belong in the OPT record). The Z bit is 0.
 * @param {Uint8Array} bytes - at least 12 octets
 * @param {object} header - the shape {@link readHeader} returns
 * @returns {Uint8Array} the same array
 */
export function writeHeader(bytes, header) {
	const word =
		(header.qr ? 0x8000 : 0) |
		(((header.opcode ?? 0) & 0xf) << 11) |
		(header.aa ? 0x0400 : 0) |
		(header.tc ? 0x0200 : 0) |
		(header.rd ? 0x0100 : 0) |
		(header.ra ? 0x0080 : 0) |
		(header.ad ? 0x0020 : 0) |
		(header.cd ? 0x0010 : 0) |
		((header.rcode ?? 0) & 0xf);
	bytes[0] = (header.id >>> 8) & 0xff;
	bytes[1] = header.id & 0xff;
	bytes[2] = word >>> 8;
	bytes[3] = word & 0xff;
	const counts = header.counts;
	if (counts) {
		bytes[4] = (counts.question >>> 8) & 0xff;
		bytes[5] = counts.question & 0xff;
		bytes[6] = (counts.answer >>> 8) & 0xff;
		bytes[7] = counts.answer & 0xff;
		bytes[8] = (counts.authority >>> 8) & 0xff;
		bytes[9] = counts.authority & 0xff;
		bytes[10] = (counts.additional >>> 8) & 0xff;
		bytes[11] = counts.additional & 0xff;
	}
	return bytes;
}
