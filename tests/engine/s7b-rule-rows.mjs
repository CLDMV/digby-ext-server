/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-rule-rows.mjs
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
 * @fileoverview Rows for the rules of slice S7b of the query engine (CLDMV/digby#13) that no numbered row pins by itself, as data.
 * Each row is `{ title, run, expect, timeout }`.
 */

import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { LANC, down, edns, env, follow, hosted, lan, once, settle, short, soaOf } from "../helpers/s7b-env.mjs";
import { T, alias, host, indexOf, part, recA, recCname, recSig, routed } from "../helpers/s3-zones.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

const ask = (name, over = {}) => ({ name, ...over });
const APP = "app.example.net.";
const WWWNET = "www.example.net.";
const CORP = "host.corp.example.com.";
const corp = () => routed("corp.example.com.", "forward");

row(
	"rule 1: a push from inside any injected function never gives a reply made from two versions of the zones",
	async () => {
		const INNER = "h.lan.example.net.";
		const fired = {};
		const mixed = [];
		for (const point of ["now", "snapshots", "classify", "zones", "encode"]) {
			for (let at = 1; at <= 30; at++) {
				let count = 0;
				let api = null;
				let second = null;
				const fire = (where) => {
					if (where !== point || api === null || ++count !== at) return;
					fired[point] = true;
					api.push(second);
				};
				const version = (n) => {
					const index = indexOf([hosted("example.com.", { "www.example.com.": alias(APP, n * 100) }), hosted("lan.example.net.", { [INNER]: host(`10.0.10.${n}`) })]);
					const zones = new Map(index.zones);
					const get = zones.get.bind(zones);
					zones.get = (key) => {
						fire("zones");
						return get(key);
					};
					return Object.freeze({ ...index, zones });
				};
				const views = Object.freeze({
					version: 1,
					classify: () => {
						fire("classify");
						return LANC;
					}
				});
				second = version(2);
				api = await env({
					index: version(1),
					views,
					hook: fire,
					begin: (question, options) => options.address(INNER, null),
					answers: () => part({ answers: [recCname(APP, INNER)], next: INNER })
				});
				await once(api, ask("www.example.com."));
				for (const reply of api.replies()) {
					const seen = `${reply.answers[0]?.split(" ")[1]} ${reply.answers.at(-1)?.split(" ").at(-1)}`;
					if (seen !== "100 10.0.10.1" && seen !== "200 10.0.10.2") mixed.push(`${point} ${at}: ${reply.rcode} ${seen}`);
				}
				if (api.replies().length !== 1) mixed.push(`${point} ${at}: ${api.replies().length} replies`);
			}
		}
		return { mixed, fired: Object.keys(fired).sort() };
	},
	{ mixed: [], fired: ["classify", "encode", "now", "snapshots", "zones"] },
	60_000
);

/** Run `fn` after `ticks` steps of the microtask queue, counted from now. */
function after(ticks, fn) {
	let step = Promise.resolve();
	for (let i = 0; i < ticks; i++) step = step.then(() => {});
	step.then(fn);
}

row(
	"rule 1: a push at every point where the code waits never gives a reply of other zones than those of the moment it is sent",
	async () => {
		const [DIRECT, WWW] = ["w.example.com.", "www.example.com."];
		const site = (n, www = alias(APP, n * 100)) =>
			indexOf([hosted("example.com.", { [WWW]: www, [DIRECT]: alias("t.example.com.", n * 100), "t.example.com.": host("10.0.10.1") }), corp()]);
		const address = () => part({ answers: [recA(APP, "203.0.113.7")] });
		/** Each way to a reply: the zones pushed, and what sets it off. `api` is new for each try. */
		const ways = {
			direct: { act: (api) => api.ask(ask(DIRECT)) },
			cached: {
				before: (api) => once(api, ask(WWW)),
				act: (api) => api.ask(ask(WWW))
			},
			held: {
				before: (api) => api.ask(ask(WWW)),
				act: (api) => api.calls[0].done(address())
			},
			failed: {
				next: () => site(2, host("10.0.10.2")),
				before: (api) => api.ask(ask(WWW)),
				act: (api) => api.calls[0].fail(Object.assign(new Error("unreachable"), { code: "unreachable" }))
			},
			chain: {
				before: async (api) => {
					api.ask(ask(WWW));
					await api.release((call) => call.n === 1, () => part({ answers: [recCname(APP, CORP)], next: CORP }));
				},
				act: (api) => api.calls[1].done(part({ answers: [recA(CORP, "10.0.10.31")] }))
			},
			stale: {
				before: async (api) => {
					await once(api, ask(WWW));
					api.clock.advance(301_000);
					api.ask(ask(WWW));
				},
				act: (api) => api.clock.advance(1800)
			}
		};
		const wrong = [];
		const seen = {};
		for (const [name, way] of Object.entries(ways)) {
			const versions = new Set();
			for (let ticks = 0; ticks <= 40; ticks++) {
				const api = await env({ index: site(1) });
				const next = way.next?.() ?? site(2);
				const push = api.channel.sent.push.bind(api.channel.sent);
				let current = null;
				api.channel.sent.push = (reply) => {
					current = api.snap.zones === next ? 2 : 1;
					return push(reply);
				};
				await way.before?.(api);
				await settle();
				const sent = api.channel.sent.length;
				// queued first, so that a single step between choosing the zones and sending is enough to be seen
				after(ticks, () => api.push(next));
				way.act(api);
				await settle();
				const reply = api.channel.sent.length > sent ? api.last() : null;
				if (reply === null) {
					wrong.push(`${name} ${ticks}: no reply`);
					continue;
				}
				// version 1 sends the alias with TTL 100, or SERVFAIL for the failed call
				const version = reply.rcode === 2 || reply.answers[0].split(" ")[1] === "100" ? 1 : 2;
				versions.add(version);
				if (version !== current) wrong.push(`${name} ${ticks}: version ${version} sent under ${current}`);
			}
			seen[name] = [...versions].sort();
		}
		return { wrong: wrong.slice(0, 8), seen };
	},
	{ wrong: [], seen: { direct: [1], cached: [1], held: [1, 2], failed: [1, 2], chain: [1, 2], stale: [1, 2] } },
	60_000
);

row(
	"rule 4: over 65,536 the oldest unused part goes first, and only as many as it takes",
	async () => {
		const [A, B, C, X] = ["a.example.net.", "b.example.net.", "c.example.net.", "x.corp.example.com."];
		// TTL 0: nothing is kept in the cache, so a part that was let go can only be had by another call
		const big = (name) => {
			const sig = recSig(name, T.A, "example.net.", { ttl: 0 });
			return { ...sig, data: { ...sig.data, signature: new Uint8Array(30_000) } };
		};
		const said = {
			[A]: () => part({ answers: [recA(A, "203.0.113.1", 0), big(A)] }),
			[B]: () => part({ answers: [recA(B, "203.0.113.2", 0), big(B)] }),
			[C]: () => part({ answers: [recCname(C, X, 0), big(C)], next: X }),
			[X]: () => part({ answers: [recA(X, "10.0.10.31", 0)] })
		};
		const site = (target) => indexOf([hosted("example.com.", { "www.example.com.": alias(target) }), corp()]);
		const api = await env({ index: site(A), transport: "tcp", answers: (question) => said[question.name]() });
		api.ask(ask("www.example.com."));
		// each answer arrives after the alias has moved on, so the part is held and not used: a, then b
		for (const target of [B, C]) {
			api.push(site(target));
			await api.release();
		}
		// c is used and needs x: now the three are over the limit, and letting a go is enough
		await api.release();
		api.push(site(B));
		await api.pump();
		return { end: api.last().answers.filter((line) => line.includes(" A ")), asked: api.calls.map((call) => call.question.name) };
	},
	{ end: ["b.example.net. 0 A 203.0.113.2"], asked: ["a.example.net.", "b.example.net.", "c.example.net.", "x.corp.example.com."] },
	30_000
);

row(
	"rule 1: a push that lands between any two microtasks after the answer: the reply is of the zones in place when it is sent",
	async () => {
		const version = (n) => indexOf([hosted("example.com.", { "www.example.com.": alias(APP, n * 100) })]);
		const wrong = [];
		const seen = new Set();
		for (let turns = 0; turns <= 16; turns++) {
			const api = await env({ index: version(1) });
			const second = version(2);
			const push = api.channel.sent.push.bind(api.channel.sent);
			let now = null;
			api.channel.sent.push = (reply) => {
				now = api.snap.zones === second ? 2 : 1;
				return push(reply);
			};
			api.ask(ask("www.example.com."));
			api.calls[0].done(part({ answers: [recA(APP, "203.0.113.7")] }));
			for (let i = 0; i < turns; i++) await Promise.resolve();
			api.push(second);
			await api.release(() => false);
			const ttl = Number(api.last().answers[0].split(" ")[1]);
			seen.add(now);
			if (ttl !== now * 100) wrong.push([turns, ttl, now]);
		}
		// both must occur, else the pushes were all too early or all too late to show anything
		return { wrong, seen: [...seen].sort() };
	},
	{ wrong: [], seen: [1, 2] }
);

row(
	"rule 3: a part keeps where it was cut: when that zone goes while the second part is waited for, the first is asked again whole",
	async () => {
		const answers = (question, options) => (question.name === WWWNET ? follow(options, WWWNET, CORP) : part({ answers: [recA(question.name, "10.0.10.31")] }));
		const api = await env({ zones: [corp()], answers });
		api.ask(ask(WWWNET));
		await api.release();
		api.push(indexOf([]));
		await api.pump();
		return { reply: short(api.last()), asked: api.asked() };
	},
	{ reply: `0 [] ${CORP} 203.0.113.7`, asked: [WWWNET, `${CORP}@corp.example.com.`, WWWNET] }
);

row(
	"rule 4: over 65,536 the parts a run doesn't use are let go, the oldest first, and the question goes on",
	async () => {
		const [A, B] = ["a.example.net.", "b.example.net."];
		const next = { [A]: "one.corp.example.com.", [B]: "two.corp.example.com." };
		const big = (name) => {
			const sig = recSig(name, T.CNAME, "example.net.");
			return { ...sig, data: { ...sig.data, signature: new Uint8Array(40_000) } };
		};
		const site = (target) => indexOf([hosted("example.com.", { "www.example.com.": alias(target) }), corp()]);
		const answers = (question) => (next[question.name] === undefined ? part({ answers: [recA(question.name, "10.0.10.31")] }) : part({ answers: [recCname(question.name, next[question.name]), big(question.name)], next: next[question.name] }));
		const api = await env({ index: site(A), transport: "tcp", answers });
		api.ask(ask("www.example.com."));
		await api.release();
		api.push(site(B));
		await api.pump();
		const reply = api.last();
		return { rcode: reply.rcode, end: reply.answers.filter((line) => line.includes(" A ")), calls: api.calls.length, large: api.counters().parts ?? null };
	},
	{ rcode: 0, end: ["two.corp.example.com. 300 A 10.0.10.31"], calls: 4, large: null }
);

row(
	"rule 4: of two unused parts that are too much together the older goes: the newer is still used without a call",
	async () => {
		const names = ["a.example.net.", "b.example.net.", "c.example.net."];
		const big = (name) => {
			const sig = recSig(name, T.A, "example.net.", { ttl: 0 });
			return { ...sig, data: { ...sig.data, signature: new Uint8Array(40_000) } };
		};
		const site = (target) => indexOf([hosted("example.com.", { "www.example.com.": alias(target) })]);
		// TTL 0: the cache keeps nothing, so only a part in hand saves a call
		const run = async (last) => {
			const api = await env({ index: site(names[0]), transport: "tcp", answers: (question) => part({ answers: [recA(question.name, "203.0.113.7", 0), big(question.name)] }) });
			api.ask(ask("www.example.com."));
			for (const target of [names[1], names[2], last]) {
				api.push(site(target));
				await api.release();
			}
			await api.pump();
			return [api.last().rcode, api.calls.length];
		};
		return { newer: await run(names[1]), older: await run(names[0]) };
	},
	{ newer: [0, 3], older: [0, 4] }
);

row(
	"rule 5: a stale part in hand gives way to a fresh entry the cache has got meanwhile",
	async () => {
		const answers = (question, options) => (question.name === APP ? follow(options, APP, CORP) : part({ answers: [recA(question.name, "10.0.10.31")] }));
		const api = await env({ zones: [corp()], answers });
		await once(api, ask(APP));
		api.clock.advance(301_000);
		api.ask(ask(APP));
		api.clock.advance(1800);
		await api.release(() => false);
		const calls = api.calls.length;
		await api.release((call) => call.n === 3);
		await api.release((call) => call.n === 4);
		const reply = api.last();
		return { held: calls, answers: reply.answers, error: reply.error, replies: api.channel.sent.length };
	},
	{ held: 4, answers: [`${APP} 300 CNAME ${CORP}`, `${CORP} 300 A 10.0.10.31`], error: [], replies: 2 }
);

row(
	"rule 6: without RD a DS question that would be asked again is answered with what the first reply said, with no call",
	async () => {
		const signed = part({ authorities: [soaOf("example.com."), recSig("example.com.", T.SOA, "example.com.")] });
		const api = await env({
			zones: [routed("example.com.", "stub")],
			answers: (question, options) => {
				if (options.route === null) return down();
				return signed;
			}
		});
		const DS = { name: "example.com.", type: T.DS, edns: edns({ dnssecOk: true }) };
		await once(api, DS);
		api.clock.advance(5001);
		await once(api, { ...DS, rd: false });
		const reply = api.last();
		return { reply: [reply.rcode, reply.authorities], calls: api.calls.length };
	},
	{ reply: [0, ["example.com. 5 SOA", "example.com. 5 RRSIG SOA"]], calls: 2 }
);

row(
	"rule 9: the age is rounded up: the time of a question plus the TTL it gets is never past the end of the entry",
	async () => {
		const api = await env({ answers: () => part({ rcode: 3, authorities: [soaOf("example.net.")] }) });
		await once(api, ask(APP));
		const seen = [];
		const late = [];
		let at = 0;
		for (const after of [0, 1, 1000, 1001, 299_900]) {
			api.clock.advance(after - at);
			at = after;
			await once(api, ask(APP));
			const ttl = Number(api.last().authorities[0].split(" ")[1]);
			seen.push(ttl);
			if (at + ttl * 1000 > 300_000) late.push(after);
		}
		return { seen, late, calls: api.calls.length };
	},
	{ seen: [300, 299, 299, 298, 0], late: [], calls: 1 }
);

row(
	"rule 9: a denial whose SOA has a TTL of a day and a MINIMUM of 300 s: no client keeps it past the end of the entry",
	async () => {
		const api = await env({ answers: () => part({ rcode: 3, authorities: [soaOf("example.net.", 86_400, 300)] }) });
		const seen = [];
		let at = 0;
		for (const after of [0, 100_000, 299_000]) {
			api.clock.advance(after - at);
			at = after;
			await once(api, ask(APP));
			// RFC 2308 section 5: a client keeps a denial for the smaller of the SOA's TTL and its MINIMUM
			const keeps = Math.min(Number(api.last().authorities[0].split(" ")[1]), 300);
			seen.push(at / 1000 + keeps);
		}
		return { seen, calls: api.calls.length };
	},
	{ seen: [300, 300, 300], calls: 1 }
);

row(
	"rule 11: a waiting place is given back in every way out: sent, refused, failed, thrown and closed",
	async () => {
		let broken = false;
		const api = await env({
			policy: { rrl: { rate: 0 }, pending: { client: 1 } },
			hook: (point) => {
				if (broken && point === "snapshots") throw new Error("no snapshots");
			}
		});
		const waiting = () => [api.engine.status().pending.total, api.counters().pending.now];
		const seen = {};
		await once(api, ask("a.example.net."));
		seen.sent = [short(api.last()), ...waiting()];

		api.ask(ask("b.example.net."));
		api.ask(ask("c.example.net."));
		await api.release(() => false);
		const refused = short(api.last());
		await api.pump();
		seen.refused = [refused, api.counters().pending.refused, ...waiting()];

		await once(api, ask("d.example.net."), lan(), down);
		seen.failed = [short(api.last()), ...waiting()];

		api.ask(ask("e.example.net."));
		broken = true;
		await api.pump();
		broken = false;
		seen.thrown = [api.last().rcode, ...waiting()];

		await once(api, ask("f.example.net."));
		seen.after = [short(api.last()), api.counters().pending.refused];

		api.ask(ask("g.example.net."));
		const before = api.channel.sent.length;
		api.engine.close();
		await api.pump();
		seen.closed = [api.channel.sent.length - before, ...waiting()];
		return seen;
	},
	{
		sent: ["0 [] 203.0.113.7", 0, 0],
		refused: ["2 []", 1, 0, 0],
		failed: ["2 [23]", 0, 0],
		thrown: [2, 0, 0],
		after: ["0 [] 203.0.113.7", 1],
		closed: [0, 0, 0]
	}
);

row(
	"the gate: one file under src makes an engine, and only that one",
	async () => {
		const root = fileURLToPath(new URL("../../src/", import.meta.url));
		const found = [];
		for (const file of await readdir(root, { recursive: true })) {
			if (!file.endsWith(".mjs")) continue;
			const text = await readFile(`${root}${file}`, "utf8");
			for (const line of text.split("\n")) if (line.includes("createEngine(") && !line.trimStart().startsWith("*")) found.push(`${file}: ${line.trim().slice(0, 29)}`);
		}
		return found.sort();
	},
	["lib/engine/engine.mjs: export function createEngine(", "lib/running.mjs: const engine = createEngine({"]
);
