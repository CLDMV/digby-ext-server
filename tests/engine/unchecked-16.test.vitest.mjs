/**
 * @fileoverview A domain's signature check switched off or on again (CLDMV/digby#16): what the server kept from before goes. An
 * answer for which a check was left out has the list `unchecked`, and after the flush no query uses it, one that was waiting at
 * that moment neither.
 */

import { describe, expect, it } from "vitest";
import { down, env, follow, hosted, lan, once, short } from "../helpers/s7b-env.mjs";
import { alias, part, recA } from "../helpers/s3-zones.mjs";
import { line, question as asking } from "../helpers/s10-env.mjs";
import { lives, make } from "../helpers/x6-env.mjs";

const NAME = "www.other.example.";
const OFF = "broken.example.";
const policy = { rrl: { rate: 0 } };

/** An answer whose one address says which call brought it. With `lists`, it says that these checks were left out. */
const said = (name, n, lists) => ({ ...part({ answers: [recA(name, `10.0.20.${n}`, 300)] }), ...(lists === undefined ? {} : { unchecked: lists }) });

/** An engine whose resolver leaves out the checks `lists(name, call)` names. */
const made = (lists) => env({ answers: (question, options, n) => said(question.name, n, lists(question.name, n)), policy });

describe("a check that is switched off or on again", () => {
	it("an unchecked answer that has run out is not served when the resolver fails; one without a list is", async () => {
		const answers = (question, options, n) => ({
			...said(question.name, n, question.name === NAME ? [OFF] : undefined),
			...(question.name === NAME ? { extend: false } : {})
		});
		const api = await env({ answers, policy });
		for (const name of [NAME, "www.sound.example."]) await once(api, { name });
		api.clock.advance(301_000);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
		expect(await once(api, { name: "www.sound.example." }, lan(), down)).toBe("0 [3] 10.0.20.2");
	});

	it("drops an answer by its list, whatever name it is kept under, and leaves the others", async () => {
		const api = await made((name) => (name === NAME ? [OFF] : undefined));
		for (const name of [NAME, "www.sound.example."]) await once(api, { name });
		// the name and below alone doesn't reach it
		api.engine.cache.flush({ name: OFF, below: true });
		expect([await once(api, { name: NAME }), api.calls.length]).toEqual(["0 [] 10.0.20.1", 2]);
		api.engine.forget([OFF]);
		expect(await once(api, { name: NAME })).toBe("0 [] 10.0.20.3");
		expect([await once(api, { name: "www.sound.example." }), api.calls.length]).toEqual(["0 [] 10.0.20.2", 3]);
	});

	it("drops what is kept at or below the name, a failure too", async () => {
		const api = await made(() => undefined);
		await once(api, { name: "www.broken.example." });
		await once(api, { name: "mail.broken.example." }, lan(), down);
		api.engine.forget([OFF]);
		for (const name of ["www.broken.example.", "mail.broken.example."]) await once(api, { name });
		expect(api.calls.length).toBe(4);
	});

	it("drops an answer with two names in its list by the second", async () => {
		const api = await made(() => ["one.example.", "two.example."]);
		await once(api, { name: NAME });
		api.engine.forget(["TWO.example."]);
		expect([await once(api, { name: NAME }), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("with no names, drops every answer with a list and no other", async () => {
		const api = await made((name) => (name === "www.sound.example." ? undefined : [name]));
		for (const name of [NAME, "www.third.example.", "www.sound.example."]) await once(api, { name });
		api.engine.forget(null);
		for (const name of [NAME, "www.third.example.", "www.sound.example."]) await once(api, { name });
		expect(api.calls.length).toBe(5);
	});

	it("gives a waiting question no answer of a call that was running, when it was unchecked, and keeps none of it", async () => {
		const api = await made((name, n) => (n === 1 ? [OFF] : undefined));
		api.ask({ name: NAME });
		api.engine.forget([OFF]);
		await api.pump();
		expect([api.replies().map(short), api.calls.length]).toEqual([["0 [] 10.0.20.2"], 2]);
		expect([await once(api, { name: NAME }), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("gives none of it to any of several clients that wait for the same call", async () => {
		const api = await made((name, n) => (n === 1 ? [OFF] : undefined));
		for (const client of [lan(50), lan(51), lan(52)]) api.ask({ name: NAME }, client);
		expect(api.calls.length).toBe(1);
		api.engine.forget([OFF]);
		await api.pump();
		expect([api.replies().map(short), api.calls.length]).toEqual([Array(3).fill("0 [] 10.0.20.2"), 2]);
	});

	it("gives a lookup none of it either", async () => {
		const api = await made((name, n) => (n === 1 ? [OFF] : undefined));
		const out = api.engine.lookup(asking({ name: NAME }));
		expect(api.calls.length).toBe(1);
		api.engine.forget([OFF]);
		await api.pump();
		expect([line(await out), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("keeps nothing of an early refresh that was running", async () => {
		const answers = (question, options, n) => ({ ...lives(100)(question, options, n), ...(n === 1 ? {} : { unchecked: [OFF] }) });
		const api = await make({ answers });
		await api.fill();
		for (const seconds of [10, 20, 95]) {
			api.to(seconds);
			api.hit();
		}
		expect(api.prefetch().started).toBe(1);
		api.engine.forget([OFF]);
		await api.release();
		expect(api.hit()).toBe("10.0.20.1");
	});

	it("drops a failure kept under another name, which may be an alias of the domain", async () => {
		const api = await made(() => undefined);
		expect(await once(api, { name: NAME }, lan(), down)).toMatch(/^2 /);
		api.engine.forget([OFF]);
		expect([await once(api, { name: NAME }), api.calls.length]).toEqual(["0 [] 10.0.20.2", 2]);
	});

	it("gives a waiting question the answer of a call that was running, when nothing was left out for it", async () => {
		const api = await made(() => undefined);
		api.ask({ name: NAME });
		api.engine.forget([OFF]);
		await api.pump();
		expect([api.replies().map(short), api.calls.length]).toEqual([["0 [] 10.0.20.1"], 1]);
	});

	it("asks again for the part of a chain that a waiting question held", async () => {
		const zones = [hosted("example.com.", { "hop.example.com.": alias("end.example.org.") })];
		const answers = (question, options, n) =>
			question.name === "www.example.net."
				? { ...follow(options, question.name, "hop.example.com."), ...(n === 1 ? { unchecked: [OFF] } : {}) }
				: part({ answers: [recA(question.name, "203.0.113.9", 60)] });
		const api = await env({ zones, answers, policy });
		api.ask({ name: "www.example.net." });
		await api.release();
		api.engine.forget([OFF]);
		await api.pump();
		expect(api.asked()).toEqual(["www.example.net.", "end.example.org.", "www.example.net."]);
		expect(api.replies().map(short)).toEqual(["0 [] hop.example.com. end.example.org. 203.0.113.9"]);
	});
});
