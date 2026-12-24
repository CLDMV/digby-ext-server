/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/reserved.mjs
 *	@Date: 2026-12-23T11:00:00-08:00 (1798052400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T11:00:00-08:00 (1798052400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The reserved names (CLDMV/digby#13, sections 6.9 and 6.10): names that every private network may use. The public parent
 * of the 99 with `proof: true` publishes signed proof that the zone isn't signed, so that validating clients accept local answers
 * (RFC 6303 section 7, RFC 8375 section 4, RFC 9665 section 8.4). The six others have no such proof. This is the only place with the
 * list: a frozen `Map` from the folded name to `{ rfc, proof }`. `reservedEntry` and `hasProof` count a name only when it is
 * exactly a listed one. `builtin.mjs` makes a zone for each, which answers for the names below it too (CLDMV/digby#72).
 */

/** @type {Map<string, { rfc: string, proof: boolean }>} */
const list = new Map();

/**
 * Enter one name.
 * @param {string} name
 * @param {string} rfc
 * @param {boolean} proof
 */
function add(name, rfc, proof) {
	if (list.has(name)) throw new Error(`reserved name ${name} listed twice`);
	list.set(name, Object.freeze({ rfc, proof }));
}

// RFC 8375 section 4: home.arpa.
add("home.arpa.", "RFC 8375", true);
// RFC 9665 section 8.4: service.arpa.
add("service.arpa.", "RFC 9665", true);

// RFC 6303 section 4.1, RFC 1918 addresses: 10/8, 172.16/12 (16 zones), 192.168/16. 18 zones.
add("10.in-addr.arpa.", "RFC 6303 section 4.1", true);
for (let n = 16; n <= 31; n++) add(`${n}.172.in-addr.arpa.`, "RFC 6303 section 4.1", true);
add("168.192.in-addr.arpa.", "RFC 6303 section 4.1", true);

// RFC 6303 section 4.2, RFC 1122 and RFC 5737 addresses: 0/8, 127/8, 169.254/16, the three documentation ranges, 255.255.255.255. 7 zones.
add("0.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("127.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("254.169.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("2.0.192.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("100.51.198.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("113.0.203.in-addr.arpa.", "RFC 6303 section 4.2", true);
add("255.255.255.255.in-addr.arpa.", "RFC 6303 section 4.2", true);

// RFC 6303 section 4.3, local IPv6 unicast addresses: :: and ::1. 2 zones.
add(`${"0.".repeat(32)}ip6.arpa.`, "RFC 6303 section 4.3", true);
add(`1.${"0.".repeat(31)}ip6.arpa.`, "RFC 6303 section 4.3", true);
// RFC 6303 section 4.4, locally assigned IPv6 addresses: fc00::/7 (d.f.ip6.arpa.). 1 zone.
add("d.f.ip6.arpa.", "RFC 6303 section 4.4", true);
// RFC 6303 section 4.5, IPv6 link-local addresses: fe80::/10 (8, 9, a, b under e.f). 4 zones.
for (const nibble of ["8", "9", "a", "b"]) add(`${nibble}.e.f.ip6.arpa.`, "RFC 6303 section 4.5", true);
// RFC 6303 section 4.6, the IPv6 example prefix: 2001:db8::/32. 1 zone.
add("8.b.d.0.1.0.0.2.ip6.arpa.", "RFC 6303 section 4.6", true);

// RFC 7793: 100.64.0.0/10 (shared address space), 64.100 to 127.100. 64 zones.
for (let n = 64; n <= 127; n++) add(`${n}.100.in-addr.arpa.`, "RFC 7793", true);

// Names that have no public proof, and none is meant for them.
add("localhost.", "RFC 6761", false);
add("test.", "RFC 6761", false);
add("invalid.", "RFC 6761", false);
add("onion.", "RFC 7686", false);
add("local.", "RFC 6762", false);
// IANA's registry of locally served zones lists it, and it has no public delegation (the public answer is a signed NXDOMAIN).
add("resolver.arpa.", "RFC 9462", false);

/** Refuse a change to the list: a frozen Map still takes `set`, so the three that change it are replaced. */
const refuse = () => {
	throw new TypeError("the list of reserved names is frozen");
};
list.set = refuse;
list.delete = refuse;
list.clear = refuse;

/** The reserved names, folded, each with its RFC and whether a public proof is meant for it. */
export const reserved = Object.freeze(list);

/**
 * Whether a folded name is exactly a listed one, and the entry.
 * @param {string} name
 * @returns {{ rfc: string, proof: boolean }|undefined}
 */
export function reservedEntry(name) {
	return list.get(name);
}

/**
 * Whether a folded name is exactly a listed one that has a public proof (the 99 of section 6.9).
 * @param {string} name
 * @returns {boolean}
 */
export function hasProof(name) {
	return list.get(name)?.proof === true;
}
