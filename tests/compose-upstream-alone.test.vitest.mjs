/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-upstream-alone.test.vitest.mjs
 *	@Date: 2026-12-25T20:04:17-08:00 (1798257857)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:04:17-08:00 (1798257857)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The composed server in an app without the resolver (CLDMV/digby#16): it starts, its zones answer, and a name
 * outside them is SERVFAIL with extended error 14.
 */

import { describe, expect, it, vi } from "vitest";
import { wire } from "./helpers/codec.mjs";
import { container } from "./helpers/snapshots.mjs";
import { host, hosted } from "./helpers/s3-zones.mjs";
import { lan, shown, sides } from "./helpers/s7b-env.mjs";
import { compose, engineOf } from "./helpers/server-env.mjs";
import { createTransport } from "./helpers/transport.mjs";

describe("the server with no resolver in the host", () => {
	it("C2: starts, answers its zones, and fails a public name with 14", async () => {
		const warn = vi.spyOn(console, "warn");
		const t = await compose();
		try {
			// nothing brought it in: the manifest doesn't require it
			expect(t.api.resolver).toBeUndefined();
			await t.api.server.snapshot.set("views", sides());
			await t.api.server.snapshot.zones.set(container({ zones: [hosted("example.net.", { "www.example.net.": host("10.0.10.20") })] }));
			const channel = createTransport(await engineOf()).udp();
			const ask = async (name, id) => {
				const query = wire.encode({ id, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name, type: 1, class: 1 }], edns: { udpSize: 1232, version: 0, dnssecOk: false, z: 0, options: [] } });
				await channel.raw(query, lan());
				return shown(channel.sent.at(-1).bytes);
			};
			expect((await t.status()).resolver).toBe(false);
			const own = await ask("www.example.net.", 1);
			expect([own.rcode, own.answers.length]).toEqual([0, 1]);
			expect(await ask("www.example.com.", 2)).toMatchObject({ rcode: 2, error: [14] });
			// an app without it is nothing to warn of
			expect(warn.mock.calls.flat().filter((line) => String(line).includes("the resolver can't be reached"))).toEqual([]);
		} finally {
			await t.close();
		}
	}, 120_000);
});
