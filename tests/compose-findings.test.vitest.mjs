/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-findings.test.vitest.mjs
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
 * @fileoverview `server.findings` composed (CLDMV/digby#18): open to health alone, from memory, and never an empty list for a
 * server that isn't running. The callers are stand-ins (`helpers/health-standin.mjs`). The rows that ask as health are red
 * until the manifest names it in `callers`.
 */

import { self } from "@cldmv/rummage/runtime";
import { composeTestHost } from "@cldmv/rummage/testing";
import { UUID } from "@cldmv/rummage/uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeAsker, writeAsker } from "./helpers/health-standin.mjs";
import { ADMIN, JOB } from "./helpers/server-env.mjs";

const SERVER = "@cldmv/digby-ext-server";

/** The code a call was refused with, or null and its value. */
const outcome = (call) =>
	Promise.resolve(call).then(
		(value) => ({ code: null, value }),
		(err) => ({ code: err?.code ?? String(err), value: null })
	);

describe("server.findings composed", () => {
	const standins = [writeAsker("@cldmv/digby-ext-health"), writeAsker("@cldmv/digby-ext-transfer")];
	let t;

	beforeAll(async () => {
		t = await composeTestHost({
			ext: new URL("..", import.meta.url),
			packages: ["@cldmv/rummage-ext-store", "@cldmv/rummage-ext-store-driver-sqlite", ...standins],
			app: "digby",
			store: "sqlite",
			actions: { observe: true, transactions: true, effects: true }
		});
	}, 300_000);
	afterAll(async () => {
		await t?.close();
		for (const dir of standins) removeAsker(dir);
	});

	const turn = async () => {
		await t.actions.idle();
		await t.scheduler.run(JOB);
		await t.scheduler.run(JOB);
	};

	it("A8: health gets the list, empty and then with a record that can't be read", async () => {
		await turn();
		expect(await outcome(t.api.health.ask())).toEqual({ code: null, value: [] });
		const unwrap = t.fault("host.records.query", { throw: new Error("the store is not ready"), when: (_args, { caller }) => caller === SERVER });
		const id = UUID.TB().toString();
		try {
			await t.as(ADMIN).invoke("records.apply", { recordType: "server-policy", op: "create", id, fields: {} });
			await turn();
			const out = await outcome(t.api.health.ask());
			expect(out.code).toBe(null);
			expect(out.value).toEqual([expect.objectContaining({ code: "server.policy", weight: "risk", reason: "unread" })]);
		} finally {
			unwrap();
		}
		// a read that works ends it, and leaves no retry behind for the rows that count reads
		await t.as(ADMIN).invoke("records.apply", { recordType: "server-policy", op: "update", id, fields: { edns: { size: 1400 } } });
		await turn();
		expect(await outcome(t.api.health.ask())).toEqual({ code: null, value: [] });
	}, 60_000);

	it("A8: another extension and other code are refused, and there is no command for a client", async () => {
		expect((await outcome(t.api.transfer.ask())).code).toBe("PERMISSION_DENIED");
		expect((await outcome(t.run(() => self.server.findings()))).code).toBe("PERMISSION_DENIED");
		const commands = await t.commands();
		expect([commands.some(({ id }) => id === "server.stats"), commands.filter(({ id }) => id.includes("findings"))]).toEqual([true, []]);
	}, 60_000);

	it("A10: asked 100 times, reads no record and writes none", async () => {
		const calls = [];
		const unwrap = ["host.records.query", "host.records.apply"].map((leaf) =>
			t.fault(leaf, {
				throw: new Error("never thrown"),
				when: (_args, { caller }) => {
					if (caller === SERVER) calls.push(leaf);
					return false;
				}
			})
		);
		try {
			for (let i = 0; i < 100; i++) await t.api.server.findings();
			expect(calls).toEqual([]);
		} finally {
			for (const off of unwrap) off();
		}
	}, 60_000);

	it("A9: fails, and never gives an empty list, for a server that isn't running or is switched off", async () => {
		const { stop } = await import("../src/lib/running.mjs");
		stop();
		expect(await outcome(t.api.server.findings())).toEqual({ code: "NOT_READY", value: null });
		const id = t.hostEvents.filter((e) => e.event === "ext:activated").map((e) => e.payload?.id).find((x) => /(^|\.)server$/.test(x ?? ""));
		// off and on again, it runs; then only switching it off stands between health and the list
		expect([(await t.setEnabled(id, false)).ok, (await t.setEnabled(id, true)).ok]).toEqual([true, true]);
		expect(await outcome(t.api.server.findings())).toEqual({ code: null, value: [] });
		expect((await t.setEnabled(id, false)).ok).toBe(true);
		const out = await outcome(t.api.health.ask());
		expect([out.code === null, out.value]).toEqual([false, null]);
	}, 60_000);
});
