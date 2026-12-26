/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-askers.test.vitest.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Who asks, composed (CLDMV/digby#113): the leaf for the views extension, the list the running engine counts into, and
 * who is told it. Rows A22 and A23 of the brief.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { self } from "@cldmv/rummage/runtime";
import manifest from "../rummage.manifest.mjs";
import { HOME, PUBLIC, SHUT } from "./helpers/askers-env.mjs";
import { ADMIN, ask, compose, engineOf, PERSON, READER } from "./helpers/server-env.mjs";
import { classifier, container } from "./helpers/snapshots.mjs";
import { example } from "./helpers/s3-example.mjs";

let t;
beforeAll(async () => {
	t = await compose();
}, 300_000);
afterAll(() => t?.close());

const push = async (result, version) => {
	await t.api.server.snapshot.set("views", classifier({ result, version }));
	await t.api.server.snapshot.zones.set(container({ zones: [example()] }));
};
const leaving = (classify) => Promise.resolve().then(() => t.api.server.askers.leaving(classify));
const live = async () => (await import("../src/lib/askers-now.mjs")).askersNow();

/** 60 questions of the router into the running list. */
async function count() {
	const { parseAddress } = await import("../src/lib/engine/address.mjs");
	const askers = await live();
	for (let i = 0; i < 60; i++) askers.asked(parseAddress("10.0.10.1"), "lan", HOME);
}

describe("server.askers.leaving", () => {
	it("is the views extension's alone", () => {
		expect(manifest.callers["askers.leaving"]).toEqual(["@cldmv/digby-ext-views"]);
		expect(manifest.public).toBeUndefined();
	});

	it("A22 answers from the running list, which is made anew at activate", async () => {
		await push(HOME, 1);
		expect(await leaving(() => PUBLIC)).toEqual([]);
		await count();
		expect(await leaving(() => PUBLIC)).toMatchObject([{ address: "10.0.10.1", listener: "lan", asked: 60 }]);
		await expect(leaving("classify")).rejects.toThrow(TypeError);
		await expect(leaving()).rejects.toThrow("leaving needs a classify function");

		const id = t.hostEvents.filter((e) => e.event === "ext:activated").map((e) => e.payload?.id).find((x) => /(^|\.)server$/.test(x ?? ""));
		expect((await t.setEnabled(id, false)).ok).toBe(true);
		expect(await live()).toBeUndefined();
		expect((await t.setEnabled(id, true)).ok).toBe(true);
		await push(HOME, 1);
		expect(await leaving(() => PUBLIC)).toEqual([]);
	});

	it("A23 refuses another extension", async () => {
		await expect(t.run(async () => self.server.askers.leaving(() => PUBLIC))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});
});

describe("the strangers of the running server", () => {
	it("are counted by its engine, and told to administrators only", async () => {
		await push(SHUT, 2);
		expect((await ask(await engineOf(), { name: "www.example.net.", address: "10.0.10.1" }))?.rcode).toBe(5);
		const one = { address: "10.0.10.1", listener: "lan", refused: true, reason: "outside" };
		expect((await live()).strangers()).toMatchObject([one]);
		for (const who of [ADMIN, READER]) {
			expect((await t.as(who).invoke("server.stats")).askers).toMatchObject({ strangers: [one], missed: 0 });
		}
		for (const who of [PERSON, null]) {
			const status = await t.as(who).invoke("server.stats").catch((err) => ({ refused: err.code }));
			expect(status).not.toHaveProperty("askers");
			expect(JSON.stringify(status)).not.toContain("10.0.10.1");
		}
	});
});
