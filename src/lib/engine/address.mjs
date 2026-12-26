/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/address.mjs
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
 * @fileoverview Client addresses, networks and ranges as octets (CLDMV/digby#13, section 9.1). An address is parsed once
 * per query into 4 or 16 octets; everything after that works on the octets. No `node:` import: the grammar is written out.
 */

const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/;
const ZONE = /^[A-Za-z0-9_.-]+$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,2})$/;

/**
 * Parse a dotted-quad IPv4 literal: four decimal octets 0-255, no leading zeros.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function parseV4(text) {
	const parts = text.split(".");
	if (parts.length !== 4) return null;
	const out = new Uint8Array(4);
	for (let i = 0; i < 4; i++) {
		if (!DECIMAL.test(parts[i])) return null;
		const n = Number(parts[i]);
		if (n > 255) return null;
		out[i] = n;
	}
	return out;
}

/**
 * Parse an IPv6 literal (no zone) into 16 octets. At most one `::`, an optional dotted IPv4 tail for the last two groups.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function parseV6(text) {
	if (!text.includes(":") || /[^0-9a-fA-F:.]/.test(text)) return null;
	let body = text;
	let tail = null;
	if (text.includes(".")) {
		const at = text.lastIndexOf(":");
		tail = parseV4(text.slice(at + 1));
		if (tail === null) return null;
		// Keep the colon that ends the head, so `::1.2.3.4` leaves `::` and `1::1.2.3.4` leaves `1::`.
		body = text.slice(0, at + 1);
		if (!body.endsWith("::")) body = body.slice(0, -1);
	}
	const halves = body.split("::");
	if (halves.length > 2) return null;
	const sides = halves.map((side) => (side === "" ? [] : side.split(":")));
	for (const side of sides) for (const group of side) if (!HEX_GROUP.test(group)) return null;
	const wanted = tail === null ? 8 : 6;
	const count = sides[0].length + (sides[1] ? sides[1].length : 0);
	if (halves.length === 2 ? count > wanted - 1 : count !== wanted) return null;
	const groups = new Array(wanted).fill(0);
	sides[0].forEach((group, i) => {
		groups[i] = parseInt(group, 16);
	});
	if (sides[1]) {
		const start = wanted - sides[1].length;
		sides[1].forEach((group, i) => {
			groups[start + i] = parseInt(group, 16);
		});
	}
	const out = new Uint8Array(16);
	for (let i = 0; i < wanted; i++) {
		out[i * 2] = groups[i] >> 8;
		out[i * 2 + 1] = groups[i] & 0xff;
	}
	if (tail !== null) out.set(tail, 12);
	return out;
}

/**
 * Is this 16-octet address an IPv4-mapped one (`::ffff:a.b.c.d`)?
 * @param {Uint8Array} octets
 * @returns {boolean}
 */
function isMapped(octets) {
	for (let i = 0; i < 10; i++) if (octets[i] !== 0) return false;
	return octets[10] === 0xff && octets[11] === 0xff;
}

/**
 * Parse an address into octets without collapsing a mapped IPv6 address. A zone (`%eth0`) after an IPv6 address is ignored.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function parseRaw(text) {
	if (typeof text !== "string") return null;
	const percent = text.indexOf("%");
	if (percent === -1) return text.includes(":") ? parseV6(text) : parseV4(text);
	const zone = text.slice(percent + 1);
	if (!ZONE.test(zone)) return null;
	return parseV6(text.slice(0, percent));
}

/**
 * Parse a client address. IPv4 gives 4 octets, IPv6 gives 16, an IPv4-mapped IPv6 address becomes its IPv4, and a zone is ignored.
 * @param {string} text
 * @returns {Uint8Array|null} `null` when the text is not an address
 */
export function parseAddress(text) {
	const raw = parseRaw(text);
	if (raw === null) return null;
	return raw.length === 16 && isMapped(raw) ? raw.slice(12) : raw;
}

/**
 * The text of a parsed address, so one address has one text: dotted decimal for 4 octets, eight lowercase hex groups for 16.
 * @param {Uint8Array} octets
 * @returns {string}
 */
export function textOf(octets) {
	if (octets.length === 4) return octets.join(".");
	const groups = [];
	for (let i = 0; i < 16; i += 2) groups.push(((octets[i] << 8) | octets[i + 1]).toString(16));
	return groups.join(":");
}

/** The key of a client on a listener: what a view can hang on. */
export const listenerKey = (text, listener) => (listener === null ? text : `${text}|${listener}`);

/**
 * Parse a network such as `10.0.10.0/24`, or a single address (a host range). Bits past the prefix are cleared.
 * @param {string} text
 * @returns {{ octets: Uint8Array, bits: number }|null} `null` when the text is not a range
 */
export function parseRange(text) {
	if (typeof text !== "string") return null;
	const slash = text.indexOf("/");
	const address = slash === -1 ? text : text.slice(0, slash);
	let raw = parseRaw(address);
	if (raw === null) return null;
	let bits = raw.length * 8;
	if (slash !== -1) {
		const prefix = text.slice(slash + 1);
		if (!DECIMAL.test(prefix)) return null;
		bits = Number(prefix);
		if (bits > raw.length * 8) return null;
	}
	if (raw.length === 16 && isMapped(raw) && bits >= 96) {
		raw = raw.slice(12);
		bits -= 96;
	}
	const octets = new Uint8Array(raw.length);
	for (let i = 0; i < octets.length; i++) {
		const keep = Math.min(8, Math.max(0, bits - i * 8));
		octets[i] = raw[i] & (0xff << (8 - keep)) & 0xff;
	}
	return { octets, bits };
}

/**
 * Is the address inside the range? Addresses of the other family never are.
 * @param {Uint8Array} octets
 * @param {{ octets: Uint8Array, bits: number }} range
 * @returns {boolean}
 */
export function inRange(octets, range) {
	if (octets.length !== range.octets.length) return false;
	for (let i = 0; i < octets.length; i++) {
		const keep = Math.min(8, Math.max(0, range.bits - i * 8));
		if (keep === 0) break;
		const mask = (0xff << (8 - keep)) & 0xff;
		if ((octets[i] & mask) !== range.octets[i]) return false;
	}
	return true;
}

/**
 * The network an address belongs to, for rate limiting: its `/24` (IPv4) or `/56` (IPv6), as a string key.
 * @param {Uint8Array} octets
 * @returns {string}
 */
export function network(octets) {
	if (octets.length === 16 && isMapped(octets)) octets = octets.slice(12);
	const length = octets.length === 4 ? 3 : 7;
	let key = octets.length === 4 ? "4" : "6";
	for (let i = 0; i < length; i++) key += (i === 0 ? ":" : ".") + octets[i];
	return key;
}

/**
 * The key a client counts under while it waits (CLDMV/digby#80): the `/56` of an outside IPv6 client, the address of every other one.
 * The `/56` is the one `network` groups by. IPv4 stays per address, because a `/24` can be a hundred different people.
 * @param {{ internal: boolean, address: string }} client - `address` is the engine's own text of a parsed address: dotted decimal, or
 *   eight lowercase hex groups with no `::`, no zone and no mapped IPv4. Any other text is its own key.
 * @returns {string}
 */
export function clientKey({ internal, address }) {
	if (internal) return address;
	const groups = address.split(":");
	if (groups.length !== 8) return address;
	return `${groups[0]}:${groups[1]}:${groups[2]}:${Number.parseInt(groups[3], 16) >> 8}/56`;
}
