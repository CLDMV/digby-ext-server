/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/names.test.vitest.mjs
 *	@Date: 2026-12-23T02:50:32-08:00 (1798023032)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T02:50:32-08:00 (1798023032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Names (CLDMV/digby#13 slice S1, rows 1.1 to 1.3): suffix walking, wire length, label count and folding.
 */

import { describe, expect, it } from "vitest";
import { fold, isAbsolute, labels, suffixes, wireLength } from "../../src/lib/engine/names.mjs";

describe("suffixes (rows 1.1, 1.2)", () => {
	it("gives the start offset of every label", () => {
		expect(suffixes("a.b.example.")).toEqual([0, 2, 4]);
	});

	it("skips an escaped dot (row 1.1)", () => {
		expect(suffixes("a\\.b.example.")).toEqual([0, 5]);
	});

	it("skips \\DDD as four characters (row 1.2)", () => {
		expect(suffixes("\\065x.example.")).toEqual([0, 6]);
	});

	it("never yields the root (row 1.2)", () => {
		expect(suffixes(".")).toEqual([]);
	});

	it("treats an escaped backslash as two characters, so the dot after it separates", () => {
		expect(suffixes("a\\\\.b.")).toEqual([0, 4]);
	});
});

describe("wireLength (row 1.3)", () => {
	it("counts octets, an escape being one", () => {
		expect(wireLength("www.example.com.")).toBe(17);
		expect(wireLength(".")).toBe(1);
		expect(wireLength("\\065.")).toBe(3);
		expect(wireLength("a\\.b.example.")).toBe(1 + 3 + 1 + 7 + 1);
	});
});

describe("labels, fold and isAbsolute", () => {
	it("counts labels, the root having none", () => {
		expect(labels("www.example.com.")).toBe(3);
		expect(labels("a\\.b.")).toBe(1);
		expect(labels(".")).toBe(0);
	});

	it("folds exactly A-Z", () => {
		expect(fold("WWW.Example.COM.")).toBe("www.example.com.");
		expect(fold("\\065.")).toBe("\\065.");
	});

	it("knows an absolute name by its unescaped final dot", () => {
		expect(isAbsolute("example.com.")).toBe(true);
		expect(isAbsolute(".")).toBe(true);
		expect(isAbsolute("example.com")).toBe(false);
		expect(isAbsolute("example\\.")).toBe(false);
	});
});
