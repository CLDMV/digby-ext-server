/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3-reserved.test.vitest.mjs
 *	@Date: 2026-12-23T10:22:54-08:00 (1798050174)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:22:54-08:00 (1798050174)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview The reserved names of DESIGN 6.9 (CLDMV/digby#13 slice S3), row 3.53: the list is the 105 names written out here, each
 * with the RFC that reserves it, and 99 of them have a public proof. Nothing in this file reads a name from the module under test
 * except to compare it with what is written here.
 */

import { describe, expect, it } from "vitest";
import { hasProof, reserved, reservedEntry } from "../../src/lib/engine/reserved.mjs";

/** [name, RFC, proof]. The numbered ranges are written as loops, everything else as a literal. */
const WRITTEN = [
	["home.arpa.", "RFC 8375", true],
	["service.arpa.", "RFC 9665", true],
	// RFC 6303 section 4.1: 18
	["10.in-addr.arpa.", "RFC 6303 section 4.1", true],
	...Array.from({ length: 16 }, (_, i) => [`${16 + i}.172.in-addr.arpa.`, "RFC 6303 section 4.1", true]),
	["168.192.in-addr.arpa.", "RFC 6303 section 4.1", true],
	// RFC 6303 section 4.2: 7
	["0.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["127.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["254.169.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["2.0.192.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["100.51.198.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["113.0.203.in-addr.arpa.", "RFC 6303 section 4.2", true],
	["255.255.255.255.in-addr.arpa.", "RFC 6303 section 4.2", true],
	// RFC 6303 section 4.3: 2
	["0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa.", "RFC 6303 section 4.3", true],
	["1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa.", "RFC 6303 section 4.3", true],
	// RFC 6303 section 4.4: 1, section 4.5: 4, section 4.6: 1
	["d.f.ip6.arpa.", "RFC 6303 section 4.4", true],
	["8.e.f.ip6.arpa.", "RFC 6303 section 4.5", true],
	["9.e.f.ip6.arpa.", "RFC 6303 section 4.5", true],
	["a.e.f.ip6.arpa.", "RFC 6303 section 4.5", true],
	["b.e.f.ip6.arpa.", "RFC 6303 section 4.5", true],
	["8.b.d.0.1.0.0.2.ip6.arpa.", "RFC 6303 section 4.6", true],
	// RFC 7793: 64
	...Array.from({ length: 64 }, (_, i) => [`${64 + i}.100.in-addr.arpa.`, "RFC 7793", true]),
	// no proof
	["localhost.", "RFC 6761", false],
	["test.", "RFC 6761", false],
	["invalid.", "RFC 6761", false],
	["onion.", "RFC 7686", false],
	["local.", "RFC 6762", false],
	["resolver.arpa.", "RFC 9462", false]
];

describe("3.53 the list of reserved names", () => {
	it("is the 105 names written out here, each with its RFC", () => {
		expect(WRITTEN).toHaveLength(105);
		expect(new Set(WRITTEN.map(([name]) => name)).size).toBe(105);
		expect(reserved.size).toBe(105);
		expect([...reserved].map(([name, entry]) => [name, entry.rfc, entry.proof]).sort()).toEqual([...WRITTEN].sort());
	});
	it("has a public proof for exactly 99", () => {
		expect(WRITTEN.filter(([, , proof]) => proof)).toHaveLength(99);
		expect([...reserved.values()].filter((entry) => entry.proof)).toHaveLength(99);
	});
	it.each(WRITTEN)("%s is listed, with %s, proof %s", (name, rfc, proof) => {
		expect(reservedEntry(name)).toEqual({ rfc, proof });
		expect(hasProof(name)).toBe(proof);
	});
	it("counts only a name that is exactly a listed one", () => {
		for (const name of ["x.home.arpa.", "arpa.", "11.in-addr.arpa.", "32.172.in-addr.arpa.", "15.172.in-addr.arpa.", "63.100.in-addr.arpa.", "128.100.in-addr.arpa.", "lan.example.com.", "x.test.", "."]) {
			expect(reservedEntry(name)).toBeUndefined();
			expect(hasProof(name)).toBe(false);
		}
	});
	it("can't be changed", () => {
		expect(() => reserved.set("example.com.", { rfc: "none", proof: true })).toThrow(TypeError);
		expect(() => reserved.delete("home.arpa.")).toThrow(TypeError);
		expect(() => reserved.clear()).toThrow(TypeError);
		expect(reserved.size).toBe(105);
		expect(Object.isFrozen(reservedEntry("home.arpa."))).toBe(true);
	});
});
