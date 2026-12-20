/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/state.test.vitest.mjs
 *	@Date: 2026-12-01T03:24:06-08:00 (1796124246)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The pointer lib's own suite (CLDMV/digby#63 §12.1): the module state `snapshot.set` writes and the
 * server's query path will read. The lib is imported inside each test — a suite that imports src/ statically holds
 * one module instance, and these tests are about the instance semantics themselves.
 */

import { describe, expect, it } from "vitest";

/** A frozen stand-in for the classifier snapshot the leaf validates (the lib stores whatever it is given). */
const snap = (version) => Object.freeze({ classify: () => null, version });

describe("the snapshot pointer (src/lib/state.mjs, CLDMV/digby#63)", () => {
	it("current answers null for a kind nothing was set under", async () => {
		const { current } = await import("../src/lib/state.mjs");
		expect(current("views")).toBeNull();
	});

	it("set stores the pointer per kind and a second set replaces it", async () => {
		const { setCurrent, current } = await import("../src/lib/state.mjs");
		const first = snap(1);
		const second = snap(2);
		setCurrent("views", first);
		expect(current("views")).toBe(first);
		setCurrent("views", second);
		expect(current("views")).toBe(second); // a second set replaces the pointer
	});

	it("kinds are independent — one kind's pointer never answers for another", async () => {
		const { setCurrent, current } = await import("../src/lib/state.mjs");
		const only = snap(7);
		setCurrent("views", only);
		expect(current("views")).toBe(only);
		expect(current("other")).toBeNull();
	});

	it("clearPointers drops every kind — the activate() reset", async () => {
		const { setCurrent, current, clearPointers } = await import("../src/lib/state.mjs");
		setCurrent("views", snap(3));
		clearPointers();
		expect(current("views")).toBeNull();
	});
});
