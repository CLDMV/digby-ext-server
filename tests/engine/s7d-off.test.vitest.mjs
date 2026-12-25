/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7d-off.test.vitest.mjs
 *	@Date: 2026-12-25T08:00:00-08:00 (1798214400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T08:00:00-08:00 (1798214400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A switched-off zone (CLDMV/digby#13 slice S7d, DESIGN 6.10): rows D1 to D13.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s7d-off-rows.mjs";
import { rows as random } from "./s7d-off-random-rows.mjs";

describe("S7d a switched-off zone", () => {
	for (const row of [...rows, ...random]) {
		it(row.title, { timeout: row.timeout }, async () => expect(await row.run()).toEqual(row.expect));
	}
});
