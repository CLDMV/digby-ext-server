/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-policy.test.vitest.mjs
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
 * @fileoverview The composed server with its policy record (CLDMV/digby#13, slice S10, rows 10.5 and 10.6): who may write it, what
 * is stored, and when the engine has it.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ask, compose, engineOf, PERSON, push } from "./helpers/server-env.mjs";

let networks = 0;
/** An address in a network of its own, so that no measure starts with what an earlier one used of the rate limit. */
const fresh = () => `10.0.${++networks}.50`;

/** How many of ten queries from one address got their whole answer: a low rate cuts the run short. */
async function whole() {
	const engine = await engineOf();
	const address = fresh();
	let count = 0;
	for (let i = 0; i < 10; i++) {
		const reply = await ask(engine, { address });
		if (reply !== null && !reply.flags.tc) count++;
	}
	return count;
}

const size = async () => (await ask(await engineOf(), { address: fresh() })).edns.udpSize;

describe("the policy record", () => {
	let t;
	beforeAll(async () => {
		t = await compose();
		await push(t);
	}, 300_000);
	afterAll(() => t?.close());
	beforeEach(() => t.tick());
	afterEach(async () => {
		for (const row of t.rows()) await t.remove(row.id);
		await t.tick();
	});

	it("runs the defaults where there is none", async () => {
		expect((await t.status()).policy).toMatchObject({ source: "default", error: null });
		expect([await size(), await whole()]).toEqual([1232, 10]);
	});

	it("applies what is written, section by section, and stores only that", async () => {
		await t.save({ edns: { size: 1400 } });
		const [{ id }] = t.rows();
		await t.change(id, { rrl: { rate: 5 } });
		await t.tick();
		expect((await t.status()).policy).toMatchObject({ source: "record", error: null });
		expect(await size()).toBe(1400);
		expect(await whole()).toBeLessThan(10);
		expect(t.rows()[0].data).toEqual({ key: "default", edns: { size: 1400 }, rrl: { rate: 5 } });
	});

	it("refuses a bad value with its field, and the old policy stays", async () => {
		await t.save({ edns: { size: 1400 } });
		const [{ id }] = t.rows();
		for (const [fields, field] of [
			[{ rrl: { rate: -1 } }, "rrl.rate"],
			[{ rrl: { speed: 1 } }, "rrl.speed"],
			[{ colour: 1 }, "colour"],
			[{ edns: 5 }, "edns"]
		]) {
			await expect(t.change(id, fields)).rejects.toMatchObject({ code: "BAD_POLICY", field });
		}
		await t.tick();
		expect(await size()).toBe(1400);
		expect(t.rows()[0].data).toEqual({ key: "default", edns: { size: 1400 } });
	});

	it("judges the record as it would be: a stored section that no longer passes refuses another one's update", async () => {
		await t.save({ edns: { size: 1400 } });
		const [{ id }] = t.rows();
		t.storage.raw.prepare("UPDATE store__records SET data = ? WHERE id = ?").run(JSON.stringify({ key: "default", rrl: { speed: 1 } }), id);
		await expect(t.change(id, { edns: { size: 1300 } })).rejects.toMatchObject({ code: "BAD_POLICY", field: "rrl.speed" });
		await t.change(id, { rrl: { rate: 7 } });
		expect(t.rows()[0].data).toEqual({ key: "default", rrl: { rate: 7 } });
	});

	it("is an administrator's to write", async () => {
		await expect(t.save({ edns: { size: 1400 } }, PERSON)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		expect(t.rows()).toEqual([]);
		await t.save({ edns: { size: 1400 } });
		const [{ id }] = t.rows();
		await expect(t.change(id, { edns: { size: 1300 } }, PERSON)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		await expect(t.remove(id, PERSON)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		expect(t.rows()[0].data.edns).toEqual({ size: 1400 });
	});

	it("goes back to the defaults when it is deleted", async () => {
		await t.save({ edns: { size: 1400 }, rrl: { rate: 5 } });
		await t.tick();
		await t.remove(t.rows()[0].id);
		await t.tick();
		expect((await t.status()).policy).toMatchObject({ source: "default", error: null });
		expect([await size(), await whole()]).toEqual([1232, 10]);
	});
});

describe("without a store", () => {
	let t;
	let warn;
	beforeAll(async () => {
		warn = vi.spyOn(console, "warn");
		t = await compose({ store: null });
		await push(t);
	}, 300_000);
	afterAll(async () => {
		await t?.close();
		warn.mockRestore();
	});

	it("runs the defaults and warns at most once", async () => {
		await t.tick();
		await t.tick();
		expect((await t.status()).policy.source).toBe("default");
		expect(await size()).toBe(1232);
		expect(warn.mock.calls.filter(([line]) => String(line).includes("server-policy")).length).toBeLessThanOrEqual(1);
	});
});
