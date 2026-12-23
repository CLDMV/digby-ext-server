/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s3fix-zone.test.vitest.mjs
 *	@Date: 2026-12-23T11:46:03-08:00 (1798055163)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T11:46:03-08:00 (1798055163)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview Follow-up rows for the review of engine S3 (CLDMV/digby#13), L8: `address` for a host in a zone hidden from the client
 * outside gives nothing, whatever kind of route named the host.
 */

import { describe, expect, it } from "vitest";
import { address } from "../../src/lib/engine/zone.mjs";
import { client, hosted, host, indexOf, outside } from "../helpers/s3-zones.mjs";

describe("3.61 (L8) a hidden zone, every kind of route that named the host", () => {
	const index = indexOf([hosted("example.net.", {}), hosted("priv.example.net.", { "a.priv.example.net.": host("10.0.10.99") }, { hidden: true })]);
	const kinds = {
		stub: { kind: "stub", zone: "x.example.org." },
		forward: { kind: "forward", zone: "x.example.org." },
		delegation: { kind: "delegation", zone: "priv.example.net.", id: "cut#priv.example.net.#ns.example.org.=10.0.10.7" },
		server: { kind: "server", name: "ns.example.org." }
	};
	for (const [kind, from] of Object.entries(kinds)) {
		it(`${kind}: nothing for a client outside, and the same for a copy made through JSON`, () => {
			expect(address(index, outside(), "a.priv.example.net.", from)).toEqual({ addresses: [] });
			expect(address(index, outside(), "a.priv.example.net.", JSON.parse(JSON.stringify(from)))).toEqual({ addresses: [] });
		});
	}
	it("null (public DNS) still goes on, and a client in the LAN gets the address", () => {
		expect(address(index, outside(), "a.priv.example.net.", null)).toBeNull();
		expect(address(index, client(), "a.priv.example.net.", kinds.stub)).toEqual({ addresses: ["10.0.10.99"] });
	});
});
