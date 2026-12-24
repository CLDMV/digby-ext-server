/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-run.test.vitest.mjs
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
 * @fileoverview Slice S7b of the query engine (CLDMV/digby#13): rows 7.1 to 7.25, run as data from `s7b-run-rows.mjs`.
 */

import { describe, expect, it } from "vitest";
import { rows } from "./s7b-run-rows.mjs";

describe("S7b: rows 7.1 to 7.25", () => {
	for (const row of rows) it(row.title, { timeout: row.timeout }, async () => expect(await row.run()).toEqual(row.expect));
});
