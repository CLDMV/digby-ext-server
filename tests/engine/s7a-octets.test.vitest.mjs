/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7a-octets.test.vitest.mjs
 *	@Date: 2026-12-24T08:00:00-08:00 (1798128000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T08:00:00-08:00 (1798128000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row 7.50 of CLDMV/digby#13, slice S7a: the reply of a question that waited is, octet for octet, what the engine of `dev`
 * before S7a gave. The rows are data in `s7a-octets-rows.mjs`, the octets are in `s7a-octets.json`. The random run against that engine
 * itself is in the proof of S7a, not here: it needs a copy of the old engine.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { engineOf, gate, OPEN } from "../helpers/s7a-env.mjs";
import { ROWS, run } from "./s7a-octets-rows.mjs";

const WANT = JSON.parse(readFileSync(new URL("./s7a-octets.json", import.meta.url), "utf8"));

describe("7.50 the reply of a waiting question is what the engine gave before this change", () => {
	it("every row has its octets, and no octets are left over", () => {
		expect(Object.keys(WANT)).toEqual(ROWS.map(([title]) => title));
	});

	for (const [title, row] of ROWS) {
		it(title, async () => {
			const held = gate();
			const env = await engineOf({ misses: held.misses, policy: row.policy ?? OPEN });
			expect(await run(env, held, row)).toEqual({ calls: 1, sent: [WANT[title]] });
		});
	}
});
