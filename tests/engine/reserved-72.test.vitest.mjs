/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/reserved-72.test.vitest.mjs
 *	@Date: 2026-12-24T12:00:00-08:00 (1798142400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T12:00:00-08:00 (1798142400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Names that never leave the network (CLDMV/digby#72): the rows of the design and those added to them, written as data. The 105 names
 * and their answers are written out here, group by group, and not taken from the source. `builtin.mjs` isn't imported, so that each
 * row fails on its own without it.
 */

import { describe, expect, it } from "vitest";
import { answer, resume } from "../../src/lib/engine/answer.mjs";
import { wireLength } from "../../src/lib/engine/names.mjs";
import { address, stops } from "../../src/lib/engine/zone.mjs";
import { classifyBy, down, edns, env, hosted, LANC, lan, once, out, soaOf, wire } from "../helpers/s7b-env.mjs";
import { alias, client, cut, heldIndex, indexOf, line, node, options, part, recA, recCname, recNsec, recSig, recSoa, record, routed, rr, T } from "../helpers/s3-zones.mjs";

const rows = [];
const row = (title, run, expected) => rows.push({ title, run, expected });

/** One reply or result in a line: the rcode, AA, the answers and the authority section. */
const fmt = (rcode, aa, answers, authorities) => `${rcode} | ${aa ? "aa" : "-"} | ${answers.map(line).join("; ")} | ${authorities.map(line).join("; ")}`;
const decoded = (bytes) => wire.decode(bytes);
const look = (bytes) => {
	const r = decoded(bytes);
	return fmt(r.rcode, r.flags.aa, r.answers, r.authorities);
};
/** Ask a question that needs no call, and give the reply in a line: "none" when nothing was sent at once. */
function at(api, over, source = lan()) {
	const before = api.channel.sent.length;
	api.ask(over, source);
	return api.channel.sent.length > before ? look(api.channel.sent[api.channel.sent.length - 1].bytes) : "none";
}

/** The SOA line of a built-in zone. */
const soa = (name, ttl = 60) => `${name} ${ttl} SOA ${name} serial 1 minimum 60`;
const empty = (name) => `0 | aa |  | ${soa(name)}`;
const missing = (name) => `3 | aa |  | ${soa(name)}`;

// ---- the 105 names, by group ----

const zeros = (n) => "0.".repeat(n);
const REVERSE = [
	// RFC 1918
	"10.in-addr.arpa.",
	...Array.from({ length: 16 }, (_, i) => `${16 + i}.172.in-addr.arpa.`),
	"168.192.in-addr.arpa.",
	// RFC 6303 section 4.2
	"0.in-addr.arpa.",
	"127.in-addr.arpa.",
	"254.169.in-addr.arpa.",
	"2.0.192.in-addr.arpa.",
	"100.51.198.in-addr.arpa.",
	"113.0.203.in-addr.arpa.",
	"255.255.255.255.in-addr.arpa.",
	// IPv6: ::, ::1, fd00::/8, fe80::/10, 2001:db8::/32
	`${zeros(32)}ip6.arpa.`,
	`1.${zeros(31)}ip6.arpa.`,
	"d.f.ip6.arpa.",
	"8.e.f.ip6.arpa.",
	"9.e.f.ip6.arpa.",
	"a.e.f.ip6.arpa.",
	"b.e.f.ip6.arpa.",
	"8.b.d.0.1.0.0.2.ip6.arpa.",
	// RFC 7793
	...Array.from({ length: 64 }, (_, i) => `${64 + i}.100.in-addr.arpa.`)
];
const PLAIN = [...REVERSE, "home.arpa.", "service.arpa.", "test."];
const DENIED = ["invalid.", "onion.", "local."];
const LOOPBACK = "localhost.";
const RESOLVER = "resolver.arpa.";

const TYPES = { SOA: T.SOA, NS: T.NS, A: T.A, AAAA: T.AAAA, PTR: T.PTR, TXT: 16, ANY: T.ANY };

/** What a name of a group and a name below it answer, for one type. */
const EXPECT = {
	plain: (name, type) => (type === "SOA" ? `0 | aa | ${soa(name)} | ` : type === "NS" || type === "ANY" ? `0 | aa | ${name} 60 NS ${name} | ` : empty(name)),
	plainBelow: (name) => missing(name),
	denied: (name) => missing(name),
	deniedBelow: (name) => missing(name),
	loopback: (name, type) => {
		if (type === "A" || type === "ANY") return `0 | aa | ${name} 60 A 127.0.0.1 | `;
		if (type === "AAAA") return `0 | aa | ${name} 60 AAAA ::1 | `;
		return type === "SOA" ? `0 | aa | ${soa(name)} | ` : empty(name);
	},
	loopbackBelow: (name, type) => {
		if (type === "A" || type === "ANY") return `0 | aa | x.${name} 60 A 127.0.0.1 | `;
		return type === "AAAA" ? `0 | aa | x.${name} 60 AAAA ::1 | ` : empty(name);
	},
	resolver: (name, type) => (type === "SOA" ? `0 | aa | ${soa(name)} | ` : type === "NS" || type === "ANY" ? `0 | aa | ${name} 60 NS ${name} | ` : empty(name)),
	resolverBelow: (name) => empty(name)
};

row(
	"1 no zones: each of the 105 names and a name below it, seven types, from Digby and nobody asked",
	async () => {
		const api = await env({ zones: [] });
		const groups = [
			["plain", PLAIN],
			["denied", DENIED],
			["loopback", [LOOPBACK]],
			["resolver", [RESOLVER]]
		];
		const wrong = [];
		let asked = 0;
		for (const [group, names] of groups) {
			for (const name of names) {
				for (const [type, number] of Object.entries(TYPES)) {
					for (const [question, expected] of [
						[name, EXPECT[group](name, type)],
						[`x.${name}`, EXPECT[`${group}Below`](name, type)]
					]) {
						asked++;
						const seen = at(api, { name: question, type: number });
						if (seen !== expected) wrong.push(`${question} ${type}: ${seen}`);
					}
				}
			}
		}
		const names = groups.flatMap(([, list]) => list);
		return { names: names.length, different: new Set(names).size, asked, wrong: wrong.length, first: wrong.slice(0, 5), calls: api.calls.length };
	},
	{ names: 105, different: 105, asked: 1470, wrong: 0, first: [], calls: 0 }
);

const gen = (index) => ({ zones: index });
const DO = { recurse: true, dnssec: { wanted: true, unchecked: false } };
const RECURSIVE = client({ recursion: true });
const q = (index, name, type = T.A, over = DO) => answer(gen(index), RECURSIVE, { name, type, class: 1 }, options(over));
const shape = (r) => (r.pending === null ? fmt(r.rcode, r.aa, r.answers, r.authorities) : `asked ${r.pending.question.name} ${r.pending.route?.zone ?? "-"} proof=${r.pending.proof}`);

row(
	"2 names beside the list are asked outside, as before",
	async () => {
		const names = ["11.in-addr.arpa.", "15.172.in-addr.arpa.", "32.172.in-addr.arpa.", "63.100.in-addr.arpa.", "128.100.in-addr.arpa.", "c.f.ip6.arpa.", "arpa.", "in-addr.arpa.", "xhome.arpa.", "x\\.home.arpa.", "ipv4only.arpa.", "example."];
		return names.map((name) => q(indexOf([]), name).pending?.question.name ?? "answered");
	},
	["11.in-addr.arpa.", "15.172.in-addr.arpa.", "32.172.in-addr.arpa.", "63.100.in-addr.arpa.", "128.100.in-addr.arpa.", "c.f.ip6.arpa.", "arpa.", "in-addr.arpa.", "xhome.arpa.", "x\\.home.arpa.", "ipv4only.arpa.", "example."]
);

row(
	"3 upper case and a name of 255 octets: the same answers, the question's letters kept",
	async () => {
		const api = await env({ zones: [] });
		const long = `${"a".repeat(63)}.${"a".repeat(63)}.${"a".repeat(63)}.${"b".repeat(45)}.10.in-addr.arpa.`;
		const ask = (name, type) => {
			const seen = at(api, { name, type });
			const bytes = api.channel.sent.at(-1)?.bytes;
			return { question: bytes === undefined ? null : decoded(bytes).questions[0].name, reply: seen.toLowerCase() };
		};
		return { nas: ask("NAS.Home.ARPA.", T.A), local: ask("LocalHost.", T.A), ptr: ask("20.10.0.10.IN-ADDR.ARPA.", T.PTR), octets: wireLength(long), long: ask(long, T.PTR).reply, calls: api.calls.length };
	},
	{
		nas: { question: "NAS.Home.ARPA.", reply: missing("home.arpa.").toLowerCase() },
		local: { question: "LocalHost.", reply: "0 | aa | localhost. 60 a 127.0.0.1 | " },
		ptr: { question: "20.10.0.10.IN-ADDR.ARPA.", reply: missing("10.in-addr.arpa.").toLowerCase() },
		octets: 255,
		long: missing("10.in-addr.arpa.").toLowerCase(),
		calls: 0
	}
);

const PTR = "20.10.0.10.in-addr.arpa.";

row(
	"4 who wins: a stored zone but the root, else the built-in one",
	async () => {
		/** The rcode, the error codes, what the answers name and who the authority is; then what was asked. For a PTR of a LAN client. */
		const ptr = async (args) => {
			const api = await env({ ...args, answers: (question) => part({ answers: [record(question.name, T.PTR, { target: "far.example.net." })] }) });
			await once(api, { name: PTR, type: T.PTR });
			const r = decoded(api.channel.sent.at(-1).bytes);
			const codes = (r.edns?.options ?? []).filter((o) => o.code === 15).map((o) => o.infoCode);
			const reply = `${r.rcode} [${codes}] ${r.answers.map((a) => a.data.target).join(" ")} ${r.authorities.map((a) => a.name).join(" ")}`;
			return [reply.replace(/ +/g, " ").trim(), api.asked()];
		};
		const got = {};
		for (const kind of ["forward", "stub"]) {
			for (const zone of ["10.in-addr.arpa.", "0.10.in-addr.arpa.", "in-addr.arpa."]) got[`${kind} ${zone}`] = await ptr({ zones: [routed(zone, kind)] });
			got[`${kind} root`] = await ptr({ zones: [routed(".", kind)] });
			got[`${kind} closed to the view`] = await ptr({ zones: [routed("10.in-addr.arpa.", kind, { views: ["main"] })] });
		}
		got.hosted = await ptr({ zones: [hosted("10.in-addr.arpa.", { [PTR]: node(rr(T.PTR, 3600, { target: "nas.example.com." })) })] });
		got.hostedAbove = await ptr({ zones: [hosted("in-addr.arpa.")] });
		got.none = await ptr({ zones: [] });
		got.rootHostedWithCut = await ptr({ zones: [hosted(".", { "10.in-addr.arpa.": cut("ns.example.net.") })] });
		got.failed = await ptr({ index: indexOf([], { failed: [{ zone: "10.in-addr.arpa.", hidden: false }] }) });
		got.held = await ptr({ index: heldIndex(indexOf([routed("10.in-addr.arpa.")]), [{ zone: "10.in-addr.arpa.", everyone: true }]) });
		got.rootFailed = await ptr({ index: indexOf([], { failed: [{ zone: ".", hidden: false }] }) });
		got.rootHeld = await ptr({ index: heldIndex(indexOf([routed(".")]), [{ zone: ".", everyone: true }]) });
		got.rootOff = await ptr({ index: indexOf([], { disabled: [{ zone: ".", hidden: false }] }) });
		// a switched-off zone: only that nobody is asked
		got.off = (await ptr({ index: indexOf([], { disabled: [{ zone: "10.in-addr.arpa.", hidden: false }] }) }))[1];
		return got;
	},
	(() => {
		const asked = (zone) => ["0 [] far.example.net.", [`${PTR}@${zone}`]];
		const own = ["3 [] 10.in-addr.arpa.", []];
		const closed = ["2 [14]", []];
		const want = {};
		for (const kind of ["forward", "stub"]) {
			for (const zone of ["10.in-addr.arpa.", "0.10.in-addr.arpa.", "in-addr.arpa."]) want[`${kind} ${zone}`] = asked(zone);
			want[`${kind} root`] = own;
			want[`${kind} closed to the view`] = ["5 []", []];
		}
		return { ...want, hosted: ["0 [] nas.example.com.", []], hostedAbove: ["3 [] in-addr.arpa.", []], none: own, rootHostedWithCut: own, failed: closed, held: closed, rootFailed: own, rootHeld: own, rootOff: own, off: [] };
	})()
);

const HIDDEN_NAMES = ["10.in-addr.arpa.", "0.10.in-addr.arpa.", PTR];
const HIDDEN_HOSTS = ["ns.10.in-addr.arpa.", "ns.0.10.in-addr.arpa."];
const OUTSIDE = client({ view: "guest", recursion: true, isLan: false });

row(
	"5 a zone hidden from the client changes nothing: the same octets, address and stop as without it",
	async () => {
		const see = async (index) => {
			const api = await env({ index });
			const give = (question) => (question.type === T.DS ? part({ authorities: [soaOf("in-addr.arpa.")] }) : part({ answers: [recA(question.name, "203.0.113.7")] }));
			const replies = [];
			for (const name of HIDDEN_NAMES) {
				for (const type of [T.PTR, T.SOA, T.NS, T.DS]) {
					const before = api.channel.sent.length;
					api.ask({ name, type, edns: edns({ dnssecOk: type === T.DS }) }, out());
					await api.pump(give);
					const sent = api.channel.sent.slice(before);
					replies.push(sent.map((s) => Buffer.from(s.bytes).toString("hex")));
				}
			}
			const counts = api.channel.sent.map((s) => {
				const r = decoded(s.bytes);
				return `${r.rcode} ${r.answers.length}/${r.authorities.length}`;
			});
			return {
				replies,
				counts,
				asked: api.asked(),
				addresses: HIDDEN_HOSTS.flatMap((host) => [null, { kind: "server", name: "ns.example.net." }].map((from) => address(index, OUTSIDE, host, from))),
				stops: HIDDEN_HOSTS.map((host) => stops(index, host, { lan: false, type: T.A }))
			};
		};
		const plain = await see(indexOf([]));
		const twins = {};
		for (const [where, zone] of [
			["at", "10.in-addr.arpa."],
			["below", "0.10.in-addr.arpa."]
		]) {
			twins[`hosted ${where}`] = indexOf([hosted(zone, {}, { hidden: true })]);
			twins[`forward ${where}`] = indexOf([routed(zone, "forward", { hidden: true })]);
			twins[`stub ${where}`] = indexOf([routed(zone, "stub", { hidden: true })]);
			twins[`failed ${where}`] = indexOf([], { failed: [{ zone, hidden: true }] });
			twins[`off ${where}`] = indexOf([], { disabled: [{ zone, hidden: true }] });
		}
		const differing = [];
		for (const [name, index] of Object.entries(twins)) if (JSON.stringify(await see(index)) !== JSON.stringify(plain)) differing.push(name);
		return { twins: Object.keys(twins).length, differing, counts: plain.counts, asked: plain.asked, addresses: plain.addresses, stops: plain.stops };
	},
	{
		twins: 10,
		differing: [],
		counts: ["0 0/1", "0 1/0", "0 1/0", "0 0/1", "3 0/1", "3 0/1", "3 0/1", "3 0/1", "3 0/1", "3 0/1", "3 0/1", "3 0/1"],
		asked: ["10.in-addr.arpa."],
		addresses: [{ addresses: [] }, { addresses: [] }, { addresses: [] }, { addresses: [] }],
		stops: [true, true]
	}
);

const NO_RECURSION = classifyBy({}, Object.freeze({ view: "lan", recursion: false, internal: false, isLan: true }));
const aliases = () => hosted("example.com.", { "to.example.com.": alias("nas.home.arpa."), "lo.example.com.": alias("localhost.") });
const chainGone = `3 | aa | to.example.com. 3600 CNAME nas.home.arpa. | ${soa("home.arpa.")}`;

row(
	"6 no recursion is refused, or gets the chain so far; RD=0 with recursion gets the answer",
	async () => {
		const none = await env({ zones: [aliases()], views: NO_RECURSION });
		const some = await env({ zones: [aliases()] });
		return {
			direct: at(none, { name: "nas.home.arpa." }),
			local: at(none, { name: "localhost." }),
			denied: at(none, { name: "onion.", type: T.ANY }),
			ds: at(none, { name: "home.arpa.", type: T.DS, edns: edns({ dnssecOk: true }) }),
			chain: at(none, { name: "to.example.com." }),
			noRd: at(some, { name: "nas.home.arpa.", rd: false }),
			noRdLocal: at(some, { name: "localhost.", rd: false }),
			noRdChain: at(some, { name: "to.example.com.", rd: false }),
			calls: [none.calls.length, some.calls.length]
		};
	},
	{
		direct: "5 | - |  | ",
		local: "5 | - |  | ",
		denied: "5 | - |  | ",
		ds: "5 | - |  | ",
		chain: "0 | aa | to.example.com. 3600 CNAME nas.home.arpa. | ",
		noRd: missing("home.arpa."),
		noRdLocal: "0 | aa | localhost. 60 A 127.0.0.1 | ",
		noRdChain: chainGone,
		calls: [0, 0]
	}
);

row(
	"7 a CNAME to a reserved name: the built-in answer, and what a public answer had behind it is dropped",
	async () => {
		const targets = { "app.example.net.": "nas.home.arpa.", "two.example.net.": "localhost." };
		const api = await env({ zones: [aliases()], answers: (question) => part({ answers: [recCname(question.name, targets[question.name]), recA(targets[question.name], "203.0.113.9")] }) });
		const through = async (name) => {
			await once(api, { name });
			return look(api.channel.sent.at(-1).bytes);
		};
		return { gone: at(api, { name: "to.example.com." }), local: at(api, { name: "lo.example.com." }), app: await through("app.example.net."), two: await through("two.example.net."), asked: api.asked() };
	},
	{
		gone: chainGone,
		local: "0 | aa | lo.example.com. 3600 CNAME localhost.; localhost. 60 A 127.0.0.1 | ",
		app: `3 | - | app.example.net. 300 CNAME nas.home.arpa. | ${soa("home.arpa.")}`,
		two: "0 | - | two.example.net. 300 CNAME localhost.; localhost. 60 A 127.0.0.1 | ",
		asked: ["app.example.net.", "two.example.net."]
	}
);

const PROVED = ["home.arpa.", "10.in-addr.arpa.", "127.in-addr.arpa."];

row(
	"8 DS at a listed name with a public proof: asked outside, else the built-in NODATA",
	async () => {
		const none = indexOf([]);
		const each = {};
		for (const name of PROVED) {
			const first = q(none, name, T.DS);
			const go = (p) => resume(gen(none), RECURSIVE, first, p, options(DO));
			each[name] = {
				signed: shape(first),
				unsigned: shape(q(none, name, T.DS, { recurse: true })),
				noRd: shape(q(none, name, T.DS, { ...DO, recurse: false })),
				rootForward: shape(q(indexOf([routed(".", "forward")]), name, T.DS)),
				rootFailed: shape(q(indexOf([], { failed: [{ zone: ".", hidden: false }] }), name, T.DS)),
				rootDelegates: shape(q(indexOf([hosted(".", { "arpa.": cut("ns.example.net.") })]), name, T.DS)),
				failed: first.pending === null ? "not asked" : shape(go(null)),
				denied: first.pending === null ? "not asked" : shape(go(part({ rcode: 3, authorities: [recSoa("arpa.")] })))
			};
		}
		return each;
	},
	Object.fromEntries(
		PROVED.map((name) => [
			name,
			{
				signed: `asked ${name} - proof=true`,
				unsigned: empty(name),
				noRd: empty(name),
				rootForward: `asked ${name} . proof=true`,
				rootFailed: empty(name),
				rootDelegates: `asked ${name} arpa. proof=true`,
				failed: `0 | aa |  | ${soa(name, 5)}`,
				denied: "3 | - |  | arpa. 300 SOA ns1.arpa. serial 1 minimum 300"
			}
		])
	)
);

row(
	"9 DS with DO at the six others and below a listed name: from Digby, nobody asked",
	async () => {
		const names = ["localhost.", "test.", "invalid.", "onion.", "local.", "resolver.arpa.", "x.home.arpa.", "x.10.in-addr.arpa.", "x.localhost."];
		return Object.fromEntries(names.map((name) => [name, shape(q(indexOf([]), name, T.DS))]));
	},
	{
		"localhost.": empty("localhost."),
		"test.": empty("test."),
		"invalid.": missing("invalid."),
		"onion.": missing("onion."),
		"local.": missing("local."),
		"resolver.arpa.": empty("resolver.arpa."),
		"x.home.arpa.": missing("home.arpa."),
		"x.10.in-addr.arpa.": missing("10.in-addr.arpa."),
		"x.localhost.": empty("localhost.")
	}
);

row(
	"10 a built-in name gives no name server an address",
	async () => {
		const index = indexOf([hosted("example.com.", { "sub.example.com.": cut("localhost.", "ns.home.arpa.") })]);
		const me = client();
		return {
			host: address(index, me, "ns.home.arpa.", null),
			fromServer: address(index, me, "ns.home.arpa.", { kind: "server", name: "ns.example.net." }),
			local: address(index, me, "localhost.", null),
			below: address(index, me, "x.localhost.", null),
			query: q(index, "x.sub.example.com.").pending.route.servers,
			asHost: address(index, me, "x.sub.example.com.", null).route.servers
		};
	},
	(() => {
		const servers = [
			{ name: "localhost.", addresses: [] },
			{ name: "ns.home.arpa.", addresses: [] }
		];
		return { host: { addresses: [] }, fromServer: { addresses: [] }, local: { addresses: [] }, below: { addresses: [] }, query: servers, asHost: servers };
	})()
);

const SIGNED_STUB = "0.10.in-addr.arpa.";

row(
	"11 DS at a signed stub zone below a listed name: the first reply stands, nobody asked in public",
	async () => {
		const api = await env({
			zones: [routed(SIGNED_STUB, "stub")],
			answers: () => part({ authorities: [soaOf(SIGNED_STUB), recNsec(SIGNED_STUB, `a.${SIGNED_STUB}`, [T.SOA, T.NS]), recSig(SIGNED_STUB, T.NSEC, SIGNED_STUB)] })
		});
		const reply = await once(api, { name: SIGNED_STUB, type: T.DS, edns: edns({ dnssecOk: true }) });
		return { reply, asked: api.asked() };
	},
	{ reply: "0 []", asked: [`${SIGNED_STUB}@${SIGNED_STUB}`] }
);

row(
	"12 in octets: PTR, localhost and onion with TTL 60, and a zone pushed afterwards is seen at once",
	async () => {
		const api = await env({ zones: [] });
		const ask = (name, type) => at(api, { name, type, edns: edns({ dnssecOk: true }) });
		const ptr = ask(PTR, T.PTR);
		const first = decoded(api.channel.sent.at(-1).bytes);
		const { ttl, data } = first.authorities[0];
		const before = [ask(PTR, T.PTR), ask("localhost.", T.A), ask("onion.", T.A)];
		api.push(indexOf([hosted("10.in-addr.arpa.", { [PTR]: node(rr(T.PTR, 3600, { target: "nas.example.com." })) })]));
		return { ptr, ad: first.flags.ad, soa: [ttl, data.mname, data.rname, data.serial, data.refresh, data.retry, data.expire, data.minimum], before, after: ask(PTR, T.PTR), calls: api.calls.length };
	},
	{
		ptr: missing("10.in-addr.arpa."),
		ad: false,
		soa: [60, "10.in-addr.arpa.", "nobody.invalid.", 1, 3600, 1200, 604800, 60],
		before: [missing("10.in-addr.arpa."), "0 | aa | localhost. 60 A 127.0.0.1 | ", missing("onion.")],
		after: `0 | aa | ${PTR} 3600 PTR nas.example.com. | `,
		calls: 0
	}
);

const PROOF = () => part({ authorities: [soaOf("arpa."), recNsec("home.arpa.", "in-addr.arpa.", [T.NS, T.RRSIG, T.NSEC])], authenticated: true });
const proofReply = "0 | - |  | arpa. 300 SOA ns1.example.com. serial 1 minimum 300; home.arpa. 300 NSEC in-addr.arpa.";

row(
	"13 a waiting question and a zone that changes: the zones of now decide",
	async () => {
		const gone = await env({ zones: [routed("10.in-addr.arpa.")] });
		gone.ask({ name: PTR, type: T.PTR });
		gone.push(indexOf([]));
		await gone.release();
		const ptr = gone.channel.sent.map((s) => look(s.bytes));

		const ds = async (start, then) => {
			const api = await env({ zones: start, answers: PROOF });
			api.ask({ name: "home.arpa.", type: T.DS, edns: edns({ dnssecOk: true }) });
			const sentBefore = api.channel.sent.length;
			api.push(indexOf(then));
			await api.pump();
			return { sentBefore, replies: api.channel.sent.map((s) => look(s.bytes)), calls: api.calls.length };
		};
		return { ptr, ptrCalls: gone.calls.length, added: await ds([], [hosted("home.arpa.")]), removed: await ds([hosted("home.arpa.")], []) };
	},
	{
		ptr: [missing("10.in-addr.arpa.")],
		ptrCalls: 1,
		added: { sentBefore: 0, replies: [proofReply], calls: 1 },
		removed: { sentBefore: 0, replies: [proofReply], calls: 1 }
	}
);

row(
	"14 the counter of replies from built-in zones: missing before the first, then counted, and in the copy that status gives",
	async () => {
		const api = await env({ zones: [aliases()], answers: (question) => (question.type === T.DS ? PROOF() : part({ answers: [recCname(question.name, "localhost.")] })) });
		const count = () => api.counters().builtin;
		const proof = { name: "home.arpa.", type: T.DS, edns: edns({ dnssecOk: true }) };
		at(api, { name: "www.example.com." });
		const before = ["builtin" in api.counters(), count()];
		at(api, { name: "nas.home.arpa." });
		const copy = api.counters();
		const first = copy.builtin;
		copy.builtin = 99;
		const kept = count();
		// the same question again is a stored reply
		at(api, { name: "nas.home.arpa." });
		const stored = count();
		at(api, { name: "lo.example.com." });
		const hostedChain = count();
		await once(api, { name: "app.example.net." });
		const publicChain = count();
		await once(api, proof);
		const proved = count();
		await once(api, { ...proof, name: "10.in-addr.arpa." }, lan(), down);
		return { before, first, kept, stored, hostedChain, publicChain, proved, failedProof: count() };
	},
	{ before: [false, undefined], first: 1, kept: 1, stored: 2, hostedChain: 3, publicChain: 4, proved: 4, failedProof: 5 }
);

row(
	"15 one engine, two clients of a view, one with recursion: a stored reply never crosses between them",
	async () => {
		const views = classifyBy({ [lan(60).address]: Object.freeze({ view: "lan", recursion: false, internal: false, isLan: true }) }, LANC);
		const api = await env({ zones: [aliases()], views });
		const rd0 = (name, source) => at(api, { name, rd: false }, source);
		return {
			with: rd0("nas.home.arpa.", lan()),
			without: rd0("nas.home.arpa.", lan(60)),
			localWith: rd0("localhost.", lan()),
			localWithout: rd0("localhost.", lan(60)),
			bareFirst: rd0("to.example.com.", lan(60)),
			chainAfter: rd0("to.example.com.", lan())
		};
	},
	{
		with: missing("home.arpa."),
		without: "5 | - |  | ",
		localWith: "0 | aa | localhost. 60 A 127.0.0.1 | ",
		localWithout: "5 | - |  | ",
		bareFirst: "0 | aa | to.example.com. 3600 CNAME nas.home.arpa. | ",
		chainAfter: chainGone
	}
);

row(
	"16 DS from our own root's delegation, for a zone below a listed name: the built-in zone between doesn't hide it",
	async () => {
		const delegation = cut("ns.example.net.");
		const [type, rrset] = rr(T.DS, 3600, { keyTag: 1, algorithm: 13, digestType: 2, digest: [1] });
		const signed = { ...delegation, rrsets: { ...delegation.rrsets, [type]: rrset } };
		const names = ["corp.local.", "0.10.in-addr.arpa."];
		const stubs = Object.fromEntries(names.map((name) => [name, shape(q(indexOf([hosted(".", { [name]: signed }), routed(name, "stub")]), name, T.DS))]));
		// at the listed name itself, with no other zone of ours
		return { ...stubs, "home.arpa.": shape(q(indexOf([hosted(".", { "home.arpa.": signed })]), "home.arpa.", T.DS)) };
	},
	{
		"home.arpa.": "0 | aa | home.arpa. 3600 DS 1 | ",
		"corp.local.": "0 | aa | corp.local. 3600 DS 1 | ",
		"0.10.in-addr.arpa.": "0 | aa | 0.10.in-addr.arpa. 3600 DS 1 | "
	}
);

/** What a signed zone's own server says to a DS question: no DS, with an NSEC the zone signed. */
const signedNodata = (name) => part({ authorities: [soaOf(name), recNsec(name, `a.${name}`, [T.SOA, T.NS]), recSig(name, T.NSEC, name)] });

row(
	"17 DS at a signed stub zone at a listed name without a public proof: the first reply stands, nobody asked above",
	async () => {
		const see = async (name, others) => {
			const api = await env({ zones: [routed(name, "stub"), ...others], answers: () => signedNodata(name) });
			const reply = await once(api, { name, type: T.DS, edns: edns({ dnssecOk: true }) });
			return { reply, asked: api.asked() };
		};
		return { alone: await see("test.", []), withRoot: await see("local.", [routed(".")]) };
	},
	{ alone: { reply: "0 []", asked: ["test.@test."] }, withRoot: { reply: "0 []", asked: ["local.@local."] } }
);

row(
	"18 our own root has set a name aside: above the listed name there is no DS, at the name itself it is an error",
	async () => {
		const aside = { ...node(), aside: { types: [T.NS], rest: false, below: true } };
		const ask = (name) => shape(q(indexOf([hosted(".", { [name]: aside })]), "home.arpa.", T.DS));
		return { above: ask("arpa."), itself: ask("home.arpa.") };
	},
	{ above: empty("home.arpa."), itself: "2 | - |  | " }
);

describe("digby#72: names that never leave the network", () => {
	for (const { title, run, expected } of rows) {
		it(title, async () => {
			expect(await run()).toEqual(expected);
		});
	}
});
