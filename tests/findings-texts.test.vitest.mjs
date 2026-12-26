/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/findings-texts.test.vitest.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The texts of the server's findings (CLDMV/digby#18): every code and reason has them, and a message, which
 * leaves the house, names nothing.
 */

import { loadJsonv } from "@cldmv/rummage/jsonv";
import { describe, expect, it } from "vitest";
import { CASES } from "./helpers/finding-cases.mjs";

describe("the texts of the findings", () => {
	it("A7: page, message and steps for every code and reason, no placeholder in a message, a value for every other", async () => {
		const { findingsOf } = await import("../src/lib/findings.mjs");
		const { createFirst } = await import("../src/lib/first.mjs");
		const { server } = await loadJsonv(new URL("../i18n/en-us.jsonv", import.meta.url));
		const found = CASES.flatMap(({ policy, strangers }) => findingsOf({ policy, strangers, first: createFirst({ now: () => 0 }) }));
		const wrong = [];
		for (const { code, reason, values } of found) {
			const texts = server.finding[code.slice("server.".length)];
			for (const kind of ["page", "message", "steps"]) {
				const text = texts?.[kind]?.[reason];
				if (typeof text !== "string" || text === "") wrong.push(`${code} ${kind}.${reason}: missing`);
				else if (kind === "message" && text.includes("{")) wrong.push(`${code} ${kind}.${reason}: a placeholder`);
				else for (const [, name] of text.matchAll(/\{([^}]*)\}/g)) if (values[name] === undefined) wrong.push(`${code} ${kind}.${reason}: no value ${name}`);
			}
		}
		expect([found.length, wrong]).toEqual([CASES.length, []]);
	});
});
