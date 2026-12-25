/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-wait-rows.mjs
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
 * @fileoverview Rows 7.46 to 7.58 of the query engine (CLDMV/digby#13, slice S7b) as data: what changes while a question waits, what
 * an answer learnt through one of our zones is worth afterwards, and the bounds. Each row is `{ title, run, expect, timeout }`. Row
 * 7.50 came with S7a, and row 7.56 has a file of its own. The switched-off zone of rows 7.52, 7.53 and 7.57 is in `s7d-off-rows.mjs`.
 */

import { LANC, OUT, OUT_SAME, asks, classifyBy, down, env, follow, hosted, lan, once, out, reject, settle, short, sides, wire } from "../helpers/s7b-env.mjs";
import { T, alias, cut, ent, glue, heldIndex, host, indexOf, part, recA, recCname, recSig, routed, rr } from "../helpers/s3-zones.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

const ask = (name, over = {}) => ({ name, ...over });
const APP = "app.example.net.";
const WWWNET = "www.example.net.";
const NS1 = "ns1.lan.example.com.";
const site = (nodes = {}, more = {}) => hosted("example.com.", { "www.example.com.": alias(APP), ...nodes }, more);
const lanZone = (nodes = { [NS1]: host("10.0.10.53") }, more = {}) => hosted("lan.example.com.", nodes, more);
const CORP = "host.corp.example.com.";
const corp = (more = {}) => routed("corp.example.com.", "forward", more);

/**
 * A name of the public side whose server is `ns1.lan.example.com.`: the resolver asks where that is as soon as it is called, and
 * answers what the server at 10.0.10.53 says, or fails when it could not get there. `made` gives the records of an answer.
 */
function throughOurs(made = (question) => part({ answers: [recA(question.name, "10.0.10.60")] })) {
	const outside = [];
	return {
		outside,
		begin: (question, options) => {
			const said = options.address(NS1, null);
			if (said === null) {
				outside.push(NS1);
				return false;
			}
			if (said.route) return said.route.to.includes("10.0.10.1");
			return said.addresses.includes("10.0.10.53");
		},
		answers: (question, options, call, reached) => {
			if (!reached) throw reject();
			return made(question, options);
		}
	};
}

row(
	"7.46 a name server of ours in a zone that is held and then private: what its server said reaches no client outside after the hold, fresh or expired; the LAN client keeps it",
	async () => {
		const zone = (hidden) => lanZone({ [NS1]: host("10.0.10.53") }, { hidden });
		const result = [];
		for (const expired of [false, true]) {
			const model = throughOurs();
			const api = await env({ zones: [zone(false)], begin: model.begin, answers: model.answers });
			await once(api, ask(WWWNET), out());
			await once(api, ask(WWWNET), lan());
			if (expired) api.clock.advance(301_000);
			const give = expired ? down : undefined;
			const step = async () => [await asks(api, ask(WWWNET), out(), give, 20), await asks(api, ask(WWWNET), lan(), give, 20)];
			const seen = [await step()];
			api.push(heldIndex(indexOf([zone(false)]), [{ zone: "lan.example.com.", everyone: false }]));
			seen.push(await step());
			const sentWhileHeld = model.outside.length;
			api.push(heldIndex(indexOf([zone(true)]), [], 2));
			seen.push(await step());
			const lanCalls = api.calls.filter((call) => call.options.view === "lan").length;
			result.push({ outside: seen.map((pair) => pair[0]), lan: seen.map((pair) => pair[1]), sentWhileHeld, lanCalls });
		}
		return result;
	},
	[
		{ outside: ["0 [] 10.0.10.60", "2 [23]", "2 [23]"], lan: ["0 [] 10.0.10.60", "0 [] 10.0.10.60", "0 [] 10.0.10.60"], sentWhileHeld: 0, lanCalls: 1 },
		{ outside: ["0 [3] 10.0.10.60", "2 [23]", "2 [23]"], lan: ["0 [3] 10.0.10.60", "0 [3] 10.0.10.60", "0 [3] 10.0.10.60"], sentWhileHeld: 0, lanCalls: 2 }
	],
	30_000
);

row(
	"7.47 a hold while a call is held: two who waited and one who came after get the answer of the zones of now, from two calls",
	async () => {
		const model = throughOurs();
		const api = await env({ zones: [lanZone()], begin: model.begin, answers: model.answers });
		api.ask(ask(WWWNET), out(50));
		api.ask(ask(WWWNET), out(51));
		api.push(heldIndex(indexOf([lanZone()]), [{ zone: "lan.example.com.", everyone: false }]));
		api.ask(ask(WWWNET), out(52));
		// the call of before the hold ends first: the two who waited for it join the call of after it, and start none
		await api.release((call) => call.n === 1);
		await api.pump();
		return { replies: api.replies().map(short), calls: api.calls.length };
	},
	{ replies: ["2 [23]", "2 [23]", "2 [23]"], calls: 2 }
);

row(
	"7.47 a chain whose first part is waited for while a hold comes: the second part is only asked with the new zones",
	async () => {
		const answers = (question, options) => (question.name === WWWNET ? follow(options, WWWNET, CORP) : part({ answers: [recA(question.name, options.route.to.includes("10.0.10.1") ? "10.0.10.31" : "10.0.10.32")] }));
		const api = await env({ zones: [corp()], answers });
		api.ask(ask(WWWNET));
		api.push(heldIndex(indexOf([corp({ to: ["10.0.10.2"], fingerprint: "b".repeat(64) })]), []));
		await api.pump();
		return { reply: short(api.last()), to: api.calls.map((call) => call.options.route?.to ?? null) };
	},
	{ reply: `0 [] ${CORP} 10.0.10.32`, to: [null, ["10.0.10.2"]] }
);

const view = (name, over = {}) => Object.freeze({ view: name, recursion: true, internal: false, isLan: true, ...over });
const everyone = (result, version) => classifyBy({}, result, version);

row(
	"7.48 views change while a question waits: it goes on as the client it is now, and never with the old answer",
	async () => {
		const run = async ({ from, to, zones, name }) => {
			const api = await env({ zones, views: from });
			api.ask(ask(name));
			api.views(to);
			await api.pump();
			const reply = api.last();
			return [short(reply), reply.answers.length, api.engine.status().pending.total];
		};
		const tagged = hosted("example.com.", { "www.example.com.": alias(APP) }, { variants: { office: { nodes: { "www.example.com.": host("10.0.10.33") } } } });
		const hidden = lanZone({ "w.lan.example.com.": alias(APP) }, { hidden: true });
		const lanView = everyone(LANC, 1);
		const throwing = Object.freeze({
			version: 2,
			classify: () => {
				throw new Error("no view");
			}
		});
		return {
			moved: await run({ from: lanView, to: everyone(view("office"), 2), zones: [tagged], name: "www.example.com." }),
			notInternal: await run({ from: everyone(view("core", { internal: true }), 1), to: everyone(OUT, 2), zones: [hidden], name: "w.lan.example.com." }),
			leftLan: await run({ from: lanView, to: everyone(OUT, 2), zones: [hidden], name: "w.lan.example.com." }),
			noRecursion: await run({ from: lanView, to: everyone(view("lan", { recursion: false }), 2), zones: [], name: APP }),
			throws: await run({ from: lanView, to: throwing, zones: [], name: APP }),
			gone: await run({ from: lanView, to: null, zones: [], name: APP })
		};
	},
	{
		moved: ["0 [] 10.0.10.33", 1, 0],
		notInternal: ["0 [] 203.0.113.7", 1, 0],
		leftLan: ["0 [] 203.0.113.7", 1, 0],
		noRecursion: ["5 []", 0, 0],
		throws: ["2 []", 0, 0],
		gone: ["2 [14]", 0, 0]
	}
);

row(
	"7.48 a client leaves the LAN, in the same view, with a part in hand that a private server gave: the part isn't used and the name is asked again as from outside",
	async () => {
		const first = throughOurs((question, options) => follow(options, question.name, CORP));
		const api = await env({
			zones: [lanZone(undefined, { hidden: true }), corp()],
			views: everyone(LANC, 1),
			begin: (question, options) => (question.name === WWWNET ? first.begin(question, options) : null),
			answers: (question, options, call, reached) => (question.name === WWWNET ? first.answers(question, options, call, reached) : part({ answers: [recA(question.name, "10.0.10.31")] }))
		});
		api.ask(ask(WWWNET));
		await api.release((call) => call.n === 1);
		const second = api.calls.length;
		api.views(everyone(OUT_SAME, 2));
		await api.pump();
		return { second, reply: short(api.last()), asked: api.asked() };
	},
	{ second: 2, reply: "2 [23]", asked: [WWWNET, `${CORP}@corp.example.com.`, WWWNET] }
);

row(
	"7.48 a client moves to another view with a part in hand that only its old view could get: the part isn't used and the name is asked again",
	async () => {
		const first = throughOurs((question, options) => follow(options, question.name, CORP));
		const x = { "x.lan.example.com.": host("10.0.10.9") };
		const api = await env({
			zones: [lanZone(x, { variants: { lan: { nodes: { [NS1]: host("10.0.10.53") } } } }), corp()],
			views: everyone(LANC, 1),
			begin: (question, options) => (question.name === WWWNET ? first.begin(question, options) : null),
			answers: (question, options, call, reached) => (question.name === WWWNET ? first.answers(question, options, call, reached) : part({ answers: [recA(question.name, "10.0.10.31")] }))
		});
		api.ask(ask(WWWNET));
		await api.release((call) => call.n === 1);
		const second = api.calls.length;
		api.views(everyone(view("office"), 2));
		await api.pump();
		return { second, reply: short(api.last()), asked: api.asked() };
	},
	{ second: 2, reply: "2 [23]", asked: [WWWNET, `${CORP}@corp.example.com.`, WWWNET] }
);

/** An RRSIG with a signature of the size given, so that a part can count as much as a row needs. */
const signature = (name, size) => {
	const sig = recSig(name, T.CNAME, "example.net.");
	return { ...sig, data: { ...sig.data, signature: new Uint8Array(size) } };
};
const BIG = 65_200;

row(
	"7.49 one part over 65,536 that would need another call is SERVFAIL, counted as large and not as a fault, with no second call; a large part that ends the reply is sent; 16 signed links are answered",
	async () => {
		const over = await env({ zones: [corp()], answers: () => part({ answers: [recCname(WWWNET, CORP), signature(WWWNET, BIG)], next: CORP }) });
		const refused = await once(over, ask(WWWNET));
		const counted = [over.counters().parts?.large, over.counters().fault, over.calls.length];

		const many = await env({ transport: "tcp", answers: (question) => part({ answers: Array.from({ length: 400 }, (_, i) => recA(question.name, `10.0.${10 + (i >> 8)}.${i & 255}`)) }) });
		const large = await many.answer(ask("big.example.net."));
		const ends = [large.rcode, large.answers.length, many.engine.status().cache.size > 65_536, many.counters().parts ?? null];

		const names = Array.from({ length: 16 }, (_, i) => `l${i}.example.net.`);
		const links = names.slice(0, 15).flatMap((name, i) => [recCname(name, names[i + 1]), signature(name, 64)]);
		const signed = await env({
			zones: [corp()],
			transport: "tcp",
			answers: (question) => (question.name === names[0] ? part({ answers: [...links, recCname(names[15], CORP), signature(names[15], 64)], next: CORP }) : part({ answers: [recA(question.name, "10.0.10.31")] }))
		});
		const chain = await signed.answer(ask(names[0]));
		return { refused, counted, ends, ordinary: [chain.rcode, chain.answers.filter((line) => line.includes(" CNAME ")).length, chain.answers.filter((line) => line.includes(" A ")).length, signed.calls.length] };
	},
	{ refused: "2 []", counted: [1, 0, 1], ends: [0, 400, true, null], ordinary: [0, 16, 1, 2] }
);

row(
	"7.51 flush while a query waits: its call loses its place and stores nothing, and the next query makes a new one",
	async () => {
		const api = await env();
		api.ask(ask(APP));
		const flushed = api.engine.cache.flush();
		api.ask(ask(APP), lan(51));
		const calls = api.calls.length;
		await api.release((call) => call.n === 1);
		const afterFirst = api.engine.status().cache.entries;
		await api.release();
		const afterSecond = api.engine.status().cache.entries;
		await once(api, ask(APP));
		return { flushed, calls: [calls, api.calls.length], kept: [afterFirst, afterSecond], replies: api.channel.sent.length };
	},
	{ flushed: { removed: 0, displaced: 1 }, calls: [2, 2], kept: [0, 1], replies: 3 }
);

/** The edits of rows 7.52 and 7.53: the zones before and after, each of which leaves the server at 10.0.10.53 out of an outside client's reach. */
const EDITS = () => {
	const x = { "x.lan.example.com.": host("10.0.10.9") };
	const both = { [NS1]: host("10.0.10.53"), ...x };
	const apexOnly = hosted("lan.example.com.", {}).variants.all.nodes;
	const withStripped = hosted("lan.example.com.", both);
	const stripped = (nodes) => hosted("lan.example.com.", both, { stripped: { all: { nodes } } });
	const { [NS1]: gone, ...rest } = withStripped.variants.all.nodes;
	void gone;
	const parent = () => hosted("example.com.", { [NS1]: host("10.0.10.53") });
	return {
		tagged: [[lanZone(both)], [lanZone(x, { variants: { lan: { nodes: { [NS1]: host("10.0.10.53") } } } })]],
		madePrivate: [[stripped({ ...apexOnly, ...withStripped.variants.all.nodes })], [stripped(rest)]],
		deleted: [[lanZone(both)], [lanZone(x)]],
		zoneDeleted: [[lanZone(both)], []],
		stubServers: [[routed("lan.example.com.", "stub")], [routed("lan.example.com.", "stub", { to: ["10.0.10.2"], fingerprint: "b".repeat(64) })]],
		closerZone: [[parent()], [parent(), hosted("lan.example.com.", {})]]
	};
};

row(
	"7.52 an ordinary edit of what leads to a name server: what that server said is in no reply to a client outside after the push, fresh or expired",
	async () => {
		const result = {};
		for (const [edit, [before, after]] of Object.entries(EDITS())) {
			const seen = [];
			for (const expired of [false, true]) {
				const model = throughOurs();
				const api = await env({ zones: before, begin: model.begin, answers: model.answers });
				const first = await once(api, ask(WWWNET), out());
				if (expired) api.clock.advance(301_000);
				api.push(indexOf(after));
				seen.push(first, await asks(api, ask(WWWNET), out(), expired ? down : undefined));
			}
			result[edit] = seen;
		}
		const model = throughOurs();
		const api = await env({ zones: EDITS().tagged[0], begin: model.begin, answers: model.answers });
		await once(api, ask(WWWNET), lan());
		api.push(indexOf(EDITS().tagged[1]));
		result.lanKeeps = [await asks(api, ask(WWWNET), lan()), api.calls.length];
		return result;
	},
	(() => {
		const each = ["0 [] 10.0.10.60", "2 [23]", "0 [] 10.0.10.60", "2 [23]"];
		return { tagged: each, madePrivate: each, deleted: each, zoneDeleted: each, stubServers: each, closerZone: each, lanKeeps: ["0 [] 10.0.10.60", 1] };
	})(),
	30_000
);

row(
	"7.53 the same edits while the call is held, for one who waited from before and one who joined after the push, and for a first part of a chain",
	async () => {
		const result = {};
		const SECRET = "secret.corp.example.com.";
		for (const [edit, [before, after]] of Object.entries(EDITS())) {
			const model = throughOurs();
			const api = await env({ zones: before, begin: model.begin, answers: model.answers });
			api.ask(ask(WWWNET), out(50));
			api.push(indexOf(after));
			api.ask(ask(WWWNET), out(51));
			await api.pump();
			const direct = [api.replies().map(short), api.calls.length];

			const first = throughOurs((question, options) => follow(options, question.name, SECRET));
			const answers = (question, options, call, reached) => (question.name === WWWNET ? first.answers(question, options, call, reached) : part({ answers: [recA(question.name, "10.0.10.31")] }));
			const chained = await env({ zones: [...before, corp()], begin: (question, options) => (question.name === WWWNET ? first.begin(question, options) : null), answers });
			chained.ask(ask(WWWNET), out());
			await chained.release((call) => call.n === 1);
			const second = chained.asked()[1];
			chained.push(indexOf([...after, corp()]));
			await chained.pump();
			result[edit] = { direct, second, chain: chained.replies().map(short) };
		}
		return result;
	},
	(() => {
		const each = { direct: [["2 [23]", "2 [23]"], 2], second: "secret.corp.example.com.@corp.example.com.", chain: ["2 [23]"] };
		return { tagged: each, madePrivate: each, deleted: each, zoneDeleted: each, stubServers: each, closerZone: each };
	})(),
	30_000
);

row(
	"7.54 another record is edited 20 times: while a query waits, with TTL 0, one call and the answer; with a cached answer no new call",
	async () => {
		const zone = (i) => indexOf([hosted("example.com.", { "x.example.com.": host(`10.0.10.${i}`) })]);
		const zero = await env({ index: zone(1), answers: (question) => part({ answers: [recA(question.name, "203.0.113.7", 0)] }) });
		zero.ask(ask(APP));
		for (let i = 2; i < 22; i++) {
			zero.push(zone(i));
			await settle();
		}
		await zero.pump();
		const kept = await env({ index: zone(1) });
		const seen = [await once(kept, ask(APP))];
		for (let i = 2; i < 22; i++) {
			kept.push(zone(i));
			seen.push(await once(kept, ask(APP)));
		}
		return { waiting: [short(zero.last()), zero.calls.length], cached: [[...new Set(seen)], kept.calls.length] };
	},
	{ waiting: ["0 [] 203.0.113.7", 1], cached: [["0 [] 203.0.113.7"], 1] }
);

/** The servers of the route, and for one with no address what `address` says for its name. */
const reached = (question, options) =>
	options.route === null || options.route.kind !== "delegation"
		? options.route !== null
		: options.route.servers.some((server) => (server.addresses.length > 0 ? server.addresses : (options.address(server.name, options.route)?.addresses ?? [])).includes("10.0.10.53"));

row(
	"7.55 routes: a cut whose server's zone turns private, a forward zone turned private, a stub zone that drops the client's view: the old entry is never used",
	async () => {
		const run = async ({ before, after, name, answers }) => {
			const api = await env({ zones: before, begin: reached, answers });
			const first = await once(api, ask(name), out());
			api.push(indexOf(after));
			return [first, await asks(api, ask(name), out())];
		};
		const server = (hidden) => hosted("lan.example.net.", { "ns1.lan.example.net.": host("10.0.10.53") }, { hidden });
		const cutZone = () => hosted("example.com.", { "sub.example.com.": cut("ns1.lan.example.net.") });
		const routedAnswer = (question, options) => part({ answers: [recA(question.name, options.route === null ? "203.0.113.7" : "10.0.10.60")] });
		return {
			cut: await run({
				before: [cutZone(), server(false)],
				after: [cutZone(), server(true)],
				name: "app.sub.example.com.",
				answers: (question, options, call, ok) => {
					if (!ok) throw reject();
					return part({ answers: [recA(question.name, "10.0.10.60")] });
				}
			}),
			forward: await run({ before: [corp()], after: [corp({ hidden: true })], name: CORP, answers: routedAnswer }),
			stub: await run({ before: [routed("corp.example.com.", "stub")], after: [routed("corp.example.com.", "stub", { views: ["lan"], fingerprint: "b".repeat(64) })], name: CORP, answers: routedAnswer })
		};
	},
	{
		cut: ["0 [] 10.0.10.60", "2 [23]"],
		forward: ["0 [] 10.0.10.60", "0 [] 203.0.113.7"],
		stub: ["0 [] 10.0.10.60", "5 []"]
	}
);

/** One question waiting, one change, then the call ends (the table of the design's section 1). */
async function change({ name = "www.example.com.", from, to, views = sides(), viewsTo, answers, source = lan() }) {
	const api = await env({ zones: from, views, answers });
	api.ask(ask(name), source);
	if (to !== undefined) api.push(Array.isArray(to) ? indexOf(to) : to);
	if (viewsTo !== undefined) api.views(viewsTo);
	await api.pump();
	const reply = api.last();
	return [api.asked(), reply.rcode, reply.error, reply.answers, reply.authorities.map((line) => line.split(" ")[0])];
}

row(
	"7.57 each line of the table: one change while one query waits",
	async () => {
		const Z = (nodes, more) => hosted("example.com.", nodes, more);
		const W = alias(APP);
		const star = host("10.0.10.9");
		const cutAt = (address) => [Z({ "sub.example.com.": cut("ns.sub.example.com."), "ns.sub.example.com.": glue(rr(T.A, 300, { address })) })];
		const from = [Z({ "www.example.com.": W })];
		return {
			ttl: await change({ from, to: [Z({ "www.example.com.": alias(APP, 60) })] }),
			aliasDeleted: await change({ from, to: [Z({})] }),
			tagged: await change({ from: [Z({ "www.example.com.": W, "*.example.com.": star })], to: [Z({ "*.example.com.": star }, { variants: { office: { nodes: { "www.example.com.": W } } } })] }),
			wildcardDeleted: await change({ from: [Z({ "*.example.com.": W })], to: [Z({})] }),
			madePrivate: await change({ from, to: [Z({ "www.example.com.": W }, { hidden: true })], source: out() }),
			held: await change({ from, to: heldIndex(indexOf(from), [{ zone: "example.com.", everyone: false }]), source: out() }),
			zoneAdded: await change({ name: "app.new.example.net.", from: [], to: [hosted("new.example.net.", { "app.new.example.net.": host("10.0.10.7") })] }),
			nearer: await change({ from, to: [Z({ "www.example.com.": host("10.0.10.8") })] }),
			chainIntoZone: await change({
				name: APP,
				from: [],
				to: [hosted("lan.example.org.", { "h.lan.example.org.": host("10.0.10.7") })],
				answers: () => part({ answers: [recCname(APP, "h.lan.example.org."), recA("h.lan.example.org.", "203.0.113.7")] })
			}),
			otherServer: await change({ name: "h.sub.example.com.", from: cutAt("10.0.10.53"), to: cutAt("10.0.10.54") }),
			leftLan: await change({ from: [Z({ "www.example.com.": W }, { hidden: true })], viewsTo: classifyBy({}, view("guest", { isLan: false, recursion: false }), 2) }),
			viewsGone: await change({ from, viewsTo: null }),
			cutWent: await change({ name: "h.sub.example.com.", from: cutAt("10.0.10.53"), to: [Z({})] }),
			wildcardHidden: await change({ from: [Z({ "*.example.com.": W })], to: [Z({ "*.example.com.": W, "www.example.com.": ent(), "x.www.example.com.": host("10.0.10.7") })] }),
			viewDropped: await change({ name: CORP, from: [routed("corp.example.com.", "stub")], to: [routed("corp.example.com.", "stub", { views: ["lan"], fingerprint: "b".repeat(64) })], source: out() }),
			nameAdded: await change({ name: APP, from: [Z({})], to: [Z({ "x.example.com.": host("10.0.10.7") })], answers: () => part({ answers: [recCname(APP, "x.example.com.")], next: "x.example.com." }) })
		};
	},
	(() => {
		const public7 = `${APP} 300 A 203.0.113.7`;
		return {
			ttl: [[APP], 0, [], [`www.example.com. 60 CNAME ${APP}`, public7], []],
			aliasDeleted: [[APP], 3, [], [], ["example.com."]],
			tagged: [[APP], 0, [], ["www.example.com. 3600 A 10.0.10.9"], []],
			wildcardDeleted: [[APP], 3, [], [], ["example.com."]],
			madePrivate: [[APP, "www.example.com."], 0, [], ["www.example.com. 300 A 203.0.113.7"], []],
			held: [[APP], 2, [14], [], []],
			zoneAdded: [["app.new.example.net."], 0, [], ["app.new.example.net. 3600 A 10.0.10.7"], []],
			nearer: [[APP], 0, [], ["www.example.com. 3600 A 10.0.10.8"], []],
			chainIntoZone: [[APP], 0, [], [`${APP} 300 CNAME h.lan.example.org.`, "h.lan.example.org. 3600 A 10.0.10.7"], []],
			otherServer: [["h.sub.example.com.@sub.example.com.", "h.sub.example.com.@sub.example.com."], 0, [], ["h.sub.example.com. 300 A 203.0.113.7"], []],
			leftLan: [[APP], 5, [], [], []],
			viewsGone: [[APP], 2, [14], [], []],
			cutWent: [["h.sub.example.com.@sub.example.com."], 3, [], [], ["example.com."]],
			wildcardHidden: [[APP], 0, [], [], ["example.com."]],
			viewDropped: [[`${CORP}@corp.example.com.`], 5, [], [], []],
			nameAdded: [[APP], 0, [], [`${APP} 300 CNAME x.example.com.`, "x.example.com. 3600 A 10.0.10.7"], []]
		};
	})()
);

row(
	"7.57 the additional section: a client that loses recursion while it waits gets the referral with the glue of now",
	async () => {
		const zones = (address) => [hosted("example.com.", { "sub.example.com.": cut("ns.sub.example.com."), "ns.sub.example.com.": glue(rr(T.A, 300, { address })) })];
		const api = await env({ zones: zones("10.0.10.53"), views: everyone(LANC, 1) });
		api.ask(ask("h.sub.example.com."));
		api.push(indexOf(zones("10.0.10.54")));
		api.views(everyone(view("lan", { recursion: false }), 2));
		await api.pump();
		const reply = wire.decode(api.channel.sent[0].bytes);
		return { rcode: reply.rcode, glue: reply.additionals.filter((record) => record.type === T.A).map((record) => record.data.address), calls: api.calls.length };
	},
	{ rcode: 0, glue: ["10.0.10.54"], calls: 1 }
);

row(
	"7.14 a query that joins a running call shares its end: at the call's 4 s it is SERVFAIL 22, 100 ms after it asked, with no second call",
	async () => {
		const api = await env();
		api.ask(ask(APP));
		api.clock.advance(3900);
		api.ask(ask(APP), lan(51));
		await settle();
		const before = api.channel.sent.length;
		api.clock.advance(100);
		await settle();
		return { before, replies: api.replies().map(short), calls: api.calls.length };
	},
	{ before: 0, replies: ["2 [22]", "2 [22]"], calls: 1 }
);

row(
	"7.58 (a) a first part from a call that asked more than 64 hosts holds only under its own zones: after an edit it alone is asked again",
	async () => {
		const zones = () => indexOf([hosted("example.com.", {}), corp()]);
		const api = await env({
			index: zones(),
			begin: (question, options) => {
				if (question.name === WWWNET) for (let i = 0; i < 65; i++) options.address(`h${i}.example.com.`, null);
			},
			answers: (question, options) => (question.name === WWWNET ? follow(options, WWWNET, CORP) : part({ answers: [recA(question.name, "10.0.10.31")] }))
		});
		api.ask(ask(WWWNET));
		await api.release();
		api.push(zones());
		await api.pump();
		return { reply: short(api.last()), asked: api.asked() };
	},
	{ reply: `0 [] ${CORP} 10.0.10.31`, asked: [WWWNET, `${CORP}@corp.example.com.`, WWWNET] }
);

/** `ns1.lan.example.com.` at another address: the answer of a call that asked for it no longer holds. */
const nsAt = (last) => indexOf([lanZone({ [NS1]: host(`10.0.10.${last}`) })]);
const askingNs = { begin: (question, options) => options.address(NS1, null), answers: (question) => part({ answers: [recA(question.name, "10.0.10.60")] }) };

row(
	"7.58 (b) the needed name server's address changes before every answer: SERVFAIL at 4 s, after 20 calls, and no call after it",
	async () => {
		const api = await env({ index: nsAt(53), ...askingNs });
		api.ask(ask(WWWNET));
		for (let i = 1; i <= 40 && api.channel.sent.length === 0; i++) {
			api.push(nsAt(53 + i));
			api.clock.advance(200);
			await api.release();
		}
		const at = [short(api.last()), api.calls.length];
		await api.pump();
		return { at, after: [api.calls.length, api.channel.sent.length, api.engine.status().pending.total] };
	},
	{ at: ["2 [22]", 20], after: [20, 1, 0] }
);

row(
	"7.58 (c) the same, changed once: two calls and the answer",
	async () => {
		const api = await env({ index: nsAt(53), ...askingNs });
		api.ask(ask(WWWNET));
		api.push(nsAt(54));
		await api.pump();
		return [short(api.last()), api.calls.length];
	},
	["0 [] 10.0.10.60", 2]
);

row(
	"7.58 (d) a failed call is asked again when what it asked has changed, with a higher strict or an ordinary edit; an edit that changes nothing it asked costs no call",
	async () => {
		const result = {};
		const cases = { strict: heldIndex(nsAt(53), []), ordinary: nsAt(53), unrelated: nsAt(54) };
		for (const [name, next] of Object.entries(cases)) {
			const model = throughOurs();
			const api = await env({ index: nsAt(54), begin: model.begin, answers: model.answers });
			api.ask(ask(WWWNET));
			api.push(next);
			await api.pump();
			result[name] = [short(api.last()), api.calls.length];
		}
		return result;
	},
	{ strict: ["0 [] 10.0.10.60", 2], ordinary: ["0 [] 10.0.10.60", 2], unrelated: ["2 [23]", 1] }
);

row(
	"7.58 (f) the call times out after an edit of what it asked: SERVFAIL at 4 s that still says why, with no second call",
	async () => {
		const api = await env({ index: nsAt(53), ...askingNs });
		api.ask(ask(WWWNET));
		api.push(nsAt(54));
		// the call and the question end at the same moment, and the call's failure belongs to the zones of before the edit
		api.clock.advance(4000);
		await settle();
		return [short(api.last()), api.calls.length, api.engine.status().pending.total];
	},
	["2 [22]", 1, 0]
);

row(
	"7.58 (e) a cut with 64 name servers with long names: what `address` was told is noted as the route's kind and zone, not the route",
	async () => {
		const names = Array.from({ length: 64 }, (_, i) => `n${i}.${"a".repeat(60)}.${"b".repeat(60)}.example.net.`);
		const api = await env({
			zones: [hosted("example.com.", { "sub.example.com.": cut(...names) })],
			begin: (question, options) => {
				for (let i = 0; i < 20; i++) options.address(`h${i}.example.com.`, options.route);
			}
		});
		const reply = await once(api, ask("app.sub.example.com."));
		const { size, entries } = api.engine.status().cache;
		return { reply, entries, small: size < 100_000, servers: api.calls[0].options.route.servers.length };
	},
	{ reply: "0 [] 203.0.113.7", entries: 1, small: true, servers: 64 }
);
