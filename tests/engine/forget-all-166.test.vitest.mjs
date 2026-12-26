/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/forget-all-166.test.vitest.mjs
 *	@Date: 2026-12-25T21:00:00-08:00 (1798261200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:00:00-08:00 (1798261200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Checking is on again, or own keys changed (CLDMV/digby#166): nothing from before is served. No answer here has the
 * list `unchecked`, since an answer from a time without checking has none.
 */

import { describe, expect, it } from "vitest";
import { down, env, follow, hosted, lan, once, short } from "../helpers/s7b-env.mjs";
import { alias, part, recA } from "../helpers/s3-zones.mjs";
import { line, question as asking } from "../helpers/s10-env.mjs";
import { lives, make } from "../helpers/x6-env.mjs";

const NAME = "www.other.example.";
const policy = { rrl: { rate: 0 } };

/** An answer whose one address says which call brought it. */
const said = (name, n) => part({ answers: [recA(name, `10.0.20.${n}`, 300)] });
const made = () => env({ answers: (question, options, n) => said(question.name, n), policy });
const forget = (api) => api.engine.forget(null, true);

describe("everything is forgotten", () => {
	it("a kept answer and a kept failure", async () => {
		const api = await made();
		await once(api, { name: NAME });
		await once(api, { name: "www.third.example." }, lan(), down);
		forget(api);
		for (const name of [NAME, "www.third.example."]) await once(api, { name });
		expect(api.calls.length).toBe(4);
	});

	it("an expired answer is not served when the resolver fails", async () => {
		const api = await made();
		await once(api, { name: NAME });
		api.clock.advance(301_000);
		forget(api);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
	});

	it("a call that was running answers none of the clients that wait for it, and is not kept", async () => {
		const api = await made();
		for (const client of [lan(50), lan(51), lan(52)]) api.ask({ name: NAME }, client);
		expect(api.calls.length).toBe(1);
		forget(api);
		await api.pump();
		expect([api.replies().map(short), api.calls.length]).toEqual([Array(3).fill("0 [] 10.0.20.2"), 2]);
		expect([await once(api, { name: NAME }), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("a lookup gets none of it", async () => {
		const api = await made();
		const out = api.engine.lookup(asking({ name: NAME }));
		forget(api);
		await api.pump();
		expect([line(await out), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("an early refresh that was running is not kept", async () => {
		const api = await make({ answers: lives(100) });
		await api.fill();
		for (const seconds of [10, 20, 95]) {
			api.to(seconds);
			api.hit();
		}
		expect(api.prefetch().started).toBe(1);
		forget(api);
		const calls = api.calls.length;
		await api.release();
		api.hit();
		expect(api.calls.length).toBe(calls + 1);
	});

	it("the part of a chain that a waiting question held is asked again", async () => {
		const zones = [hosted("example.com.", { "hop.example.com.": alias("end.example.org.") })];
		const answers = (question, options) =>
			question.name === "www.example.net." ? follow(options, question.name, "hop.example.com.") : part({ answers: [recA(question.name, "203.0.113.9", 60)] });
		const api = await env({ zones, answers, policy });
		api.ask({ name: "www.example.net." });
		await api.release();
		forget(api);
		await api.pump();
		expect(api.asked()).toEqual(["www.example.net.", "end.example.org.", "www.example.net.", "end.example.org."]);
		expect(api.replies().map(short)).toEqual(["0 [] hop.example.com. end.example.org. 203.0.113.9"]);
	});

	it("what is fetched afterwards is kept and used as ever", async () => {
		const api = await made();
		forget(api);
		api.ask({ name: NAME });
		await api.pump();
		forget(api);
		for (let i = 0; i < 2; i++) await once(api, { name: NAME });
		expect(api.calls.length).toBe(2);
	});

	it("leaves a flush by an administrator as it was: who waits for a running call gets its answer", async () => {
		const api = await made();
		api.ask({ name: NAME });
		api.engine.cache.flush();
		await api.pump();
		expect([api.replies().map(short), api.calls.length]).toEqual([["0 [] 10.0.20.1"], 1]);
	});
});
