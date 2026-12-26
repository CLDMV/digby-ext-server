/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/names-kept.test.vitest.mjs
 *	@Date: 2026-12-25T19:37:01-08:00 (1798256221)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:37:01-08:00 (1798256221)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `server.names.kept` (CLDMV/digby#13, slice S10): whether a name is one that is answered here and never asked in
 * public. The last row holds it against the engine itself.
 */

import { describe, expect, it } from "vitest";
import { wire } from "./helpers/codec.mjs";
import { createResolver } from "./helpers/resolver.mjs";
import { classifier, container, zone } from "./helpers/snapshots.mjs";
import { ask } from "./helpers/server-env.mjs";
import { reserved } from "../src/lib/engine/reserved.mjs";
import { buildIndex } from "../src/lib/engine/intake.mjs";

const load = () => import("../src/api/server/names/kept.mjs");

const KEPT = ["home.arpa", "x.HOME.arpa.", "5.0.0.10.in-addr.arpa", "local", "test"];
const NOT_KEPT = ["arpa", "example.com", "xhome.arpa", "7.113.0.203.in-addr.arpa", "."];
const listed = [...reserved.keys()].flatMap((name) => [name, `x.${name}`]);

describe("names.kept", () => {
	it("is true for the names kept here and false for the others", async () => {
		const { kept } = await load();
		expect(KEPT.map((name) => kept({ name }))).toEqual(KEPT.map(() => true));
		expect(NOT_KEPT.map((name) => kept({ name }))).toEqual(NOT_KEPT.map(() => false));
		expect(listed.filter((name) => !kept({ name }))).toEqual([]);
	});

	it("refuses a name the codec refuses", async () => {
		const { kept } = await load();
		for (const args of [{ name: "" }, { name: `${"a".repeat(64)}.example.com` }, {}, undefined, null]) {
			expect(() => kept(args)).toThrow(expect.objectContaining({ code: "BAD_NAME", field: "name" }));
		}
	});

	it("says of each name what the engine does with it", async () => {
		const { kept } = await load();
		const { createEngine } = await import("../src/lib/engine/engine.mjs");
		const root = zone({ name: ".", kind: "forward" });
		const names = [...listed, ...NOT_KEPT.filter((name) => name !== ".").map((name) => `${name}.`)];
		const wrong = [];
		for (const name of names) {
			// the name's own zone, or the one it is below, is switched off; a forward zone for everything would send it away
			const off = name.startsWith("x.") ? name.slice(2) : name;
			const index = buildIndex(container({ zones: [root], disabled: [{ zone: off, hidden: false }] }));
			const resolver = createResolver();
			resolver.answer(name, 1, {});
			let calls = 0;
			const engine = createEngine({
				wire,
				snapshots: () => ({ views: classifier(), zones: index }),
				resolve: (question, options) => {
					calls++;
					return resolver.resolve(question, options);
				},
				clock: { now: () => performance.now(), wall: () => Date.now() / 1000 },
				random: (n) => new Uint8Array(n)
			});
			await ask(engine, { name });
			engine.close();
			if (kept({ name }) !== (calls === 0)) wrong.push([name, kept({ name }), calls]);
		}
		expect(wrong).toEqual([]);
	});
});
