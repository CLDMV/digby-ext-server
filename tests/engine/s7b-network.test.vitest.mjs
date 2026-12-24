/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-network.test.vitest.mjs
 *	@Date: 2026-12-23T20:00:00-08:00 (1798084800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T20:00:00-08:00 (1798084800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slice S7b of the query engine (CLDMV/digby#13): the row for rule 13, run as data from `s7b-network-rows.mjs`.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s7b-network-rows.mjs";

describe("S7b: how waiting questions are counted", () => {
	for (const row of rows) it(row.title, { timeout: row.timeout }, async () => expect(await row.run()).toEqual(row.expect));
});
