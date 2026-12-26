/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/certificate.test.vitest.mjs
 *	@Date: 2026-12-25T16:33:22-08:00 (1798245202)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T16:33:22-08:00 (1798245202)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What is wrong with the certificate of encrypted DNS (CLDMV/digby#115, slice E2): `certificateState`, its texts, and
 * what of it goes to health. The file under test is loaded in each row, so a row that reads files still runs when it can't load.
 */

import { readFileSync } from "node:fs";
import { loadJsonv } from "@cldmv/rummage/jsonv";
import { describe, expect, it } from "vitest";

const judge = async (input) => (await import("../src/lib/certificate.mjs")).certificateState(input);
const stateOf = async (input) => {
	try {
		return (await judge(input)).state;
	} catch (error) {
		return `threw ${error.constructor.name}`;
	}
};

const NAME = "dns.lan.example.com";
const DAY = 86_400_000;
const FROM = "2027-02-01T00:00:00Z";
const TO = "2027-05-02T00:00:00Z";
const NOW = Date.parse("2027-03-01T00:00:00Z");

const row = (state = "listening", code = null, reason = null, address = "10.0.10.11") => ({ address, port: 853, state, code, reason });
const bad = (reason) => row("waiting", "net-certificate", reason);
const cert = (over = {}) => ({ names: [NAME], valid: { from: FROM, to: TO }, selfSigned: false, covers: true, refused: null, ...over });
const refusedCert = { code: "net-certificate", reason: "mismatch", at: "2027-02-20T00:00:00Z" };
/** A certificate that is good, and a listener that is open. */
const good = (over = {}) => ({ on: true, name: NAME, refusal: null, rows: [row()], certificate: cert(), address: true, now: NOW, ...over });

/** What the values of the good certificate are. */
const FULL = { name: NAME, names: [NAME], more: 0, from: "2027-02-01", until: "2027-05-02" };
const BARE = { name: NAME };
const named = { on: true, name: NAME, now: NOW };
const held = { ...named, certificate: cert() };

/** Each state from its smallest input: the input, its weight and its values. */
const SMALLEST = {
	off: [{ on: false }, null, {}],
	unnamed: [{ on: true }, null, {}],
	unset: [{ ...named, refusal: { code: "net-certificate", reason: "unset" } }, "outage", BARE],
	missing: [{ ...named, rows: [bad("missing")] }, "outage", BARE],
	unreadable: [{ ...named, rows: [bad("unreadable")] }, "outage", BARE],
	mismatch: [{ ...named, rows: [bad("mismatch")] }, "outage", BARE],
	unknown: [named, null, BARE],
	self: [{ ...named, certificate: cert({ selfSigned: true }) }, "outage", FULL],
	early: [{ ...held, now: Date.parse("2027-01-31T00:00:00Z") }, "outage", FULL],
	expired: [{ ...held, now: Date.parse("2027-05-03T00:00:00Z") }, "outage", FULL],
	name: [{ ...named, certificate: cert({ names: ["lab.example.com"], covers: false }) }, "outage", { ...FULL, names: ["lab.example.com"] }],
	address: [{ ...held, address: false }, "outage", FULL],
	refused: [{ ...named, certificate: cert({ refused: refusedCert }) }, "risk", { ...FULL, why: "mismatch" }],
	soon: [{ ...held, now: Date.parse("2027-04-25T00:00:00Z") }, "risk", FULL],
	good: [held, null, FULL]
};
const WEIGHTED = ["unset", "missing", "unreadable", "mismatch", "self", "early", "expired", "name", "address", "refused", "soon"];

/** A certificate with 120 names, one of them of 600 characters, and a renewal refused with 900 characters. */
const LARGE = good({
	certificate: cert({
		names: ["n".repeat(600), ...Array.from({ length: 119 }, (_, i) => `n${i}.lan.example.com`)],
		refused: { code: "net-certificate", reason: "r".repeat(900), at: "2027-02-20T00:00:00Z" }
	})
});

const deepFreeze = (value) => {
	if (value && typeof value === "object") Object.values(value).forEach(deepFreeze);
	return Object.freeze(value);
};

describe("E2 certificate", () => {
	it("E2 states: each from its smallest input", async () => {
		const seen = {};
		const wanted = {};
		for (const [state, [input, weight, values]] of Object.entries(SMALLEST)) {
			seen[state] = await judge(input);
			wanted[state] = { state, open: false, weight, values };
		}
		expect(seen).toEqual(wanted);
	});

	it("E2 order: of two states that are both true the upper one counts", async () => {
		const dates = (from, to) => ({ valid: { from, to } });
		const late = Date.parse("2027-05-03T00:00:00Z");
		const last = Date.parse("2027-04-25T00:00:00Z");
		const early = Date.parse("2027-01-31T00:00:00Z");
		const inputs = {
			"off over unnamed": { on: false },
			"unnamed over unset": { on: true, refusal: { code: "net-certificate", reason: "unset" } },
			"unset over missing": { ...named, refusal: { code: "net-certificate", reason: "unset" }, rows: [bad("missing")] },
			"missing over unreadable": { ...named, rows: [bad("unreadable"), bad("missing")] },
			"unreadable over mismatch": { ...named, rows: [bad("mismatch"), bad("unreadable")] },
			"mismatch over unknown": { ...named, rows: [bad("mismatch")] },
			"unknown over self": { ...named, refusal: { code: "net-port" }, certificate: cert({ selfSigned: true }) },
			"self over early": { ...named, certificate: cert({ selfSigned: true }), now: early },
			"self over expired": { ...named, certificate: cert({ selfSigned: true }), now: late },
			"early over expired": { ...named, certificate: cert(dates(TO, FROM)) },
			"expired over name": { ...named, certificate: cert({ covers: false }), now: late },
			"name over address": { ...named, certificate: cert({ covers: false }), address: false },
			"address over refused": { ...named, certificate: cert({ refused: refusedCert }), address: false },
			"refused over soon": { ...named, certificate: cert({ refused: refusedCert }), now: last },
			"soon over good": { ...held, now: last }
		};
		const seen = {};
		for (const [label, input] of Object.entries(inputs)) seen[label] = await stateOf(input);
		expect(seen).toEqual(Object.fromEntries(Object.keys(inputs).map((label) => [label, label.split(" ")[0]])));
	});

	it("E2 dates: both ends are part of the validity", async () => {
		const when = (now) => stateOf(good({ now }));
		expect({
			atFrom: await when(Date.parse(FROM)),
			beforeFrom: await when(Date.parse(FROM) - 1),
			atTo: await when(Date.parse(TO)),
			afterTo: await when(Date.parse(TO) + 1)
		}).toEqual({ atFrom: "good", beforeFrom: "early", atTo: "soon", afterTo: "expired" });
	});

	it("E2 soon: 14 days, or a third of the lifetime if that is less", async () => {
		const to = Date.parse(TO);
		const start = Date.parse(FROM);
		const short = (now) => stateOf(good({ certificate: cert({ valid: { from: FROM, to: new Date(start + 6 * DAY).toISOString() } }), now }));
		expect({
			long14: await stateOf(good({ now: to - 14 * DAY })),
			longLess: await stateOf(good({ now: to - 14 * DAY + 1 })),
			shortDay1: await short(start + DAY),
			shortTwoLeft: await short(start + 4 * DAY),
			shortLess: await short(start + 4 * DAY + 1)
		}).toEqual({ long14: "good", longLess: "soon", shortDay1: "good", shortTwoLeft: "good", shortLess: "soon" });
	});

	it("E2 clock: only the time handed in counts, two years before or after this machine's", async () => {
		const real = Date.now();
		const around = (now) => stateOf(good({ now, certificate: cert({ valid: { from: new Date(now - 30 * DAY).toISOString(), to: new Date(now + 60 * DAY).toISOString() } }) }));
		expect({ past: await around(real - 730 * DAY), future: await around(real + 730 * DAY) }).toEqual({ past: "good", future: "good" });
	});

	it("E2 covers: rummage's answer counts, the names are not compared here", async () => {
		expect({
			listedNotCovered: await stateOf(good({ certificate: cert({ names: [NAME], covers: false }) })),
			coveredNotListed: await stateOf(good({ certificate: cert({ names: ["other.example.com"], covers: true }) }))
		}).toEqual({ listedNotCovered: "name", coveredNotListed: "good" });
	});

	it("E2 unknown: what can't be told is never good", async () => {
		const without = (key) => {
			const made = cert();
			delete made[key];
			return made;
		};
		const dates = (from, to) => cert({ valid: { from, to } });
		const certificates = {
			"no covers": without("covers"),
			"no selfSigned": without("selfSigned"),
			"names not a list": cert({ names: NAME }),
			"a name that is no text": cert({ names: [null] }),
			"no dates": without("valid"),
			"from empty": dates("", TO),
			"from a word": dates("soon", TO),
			"from nothing": dates(undefined, TO),
			"from without a zone": dates("2027-02-01T00:00:00", TO),
			"to without a zone": dates(FROM, "2027-05-02T00:00:00"),
			"to empty": dates(FROM, ""),
			"to a word": dates(FROM, "soon"),
			"to nothing": dates(FROM, undefined)
		};
		const seen = {};
		for (const [label, certificate] of Object.entries(certificates)) seen[label] = await stateOf(good({ certificate }));
		seen["now not a number"] = await stateOf(good({ now: Number.NaN }));
		seen["no now"] = await stateOf(good({ now: undefined }));
		expect(seen).toEqual(Object.fromEntries(Object.keys(seen).map((label) => [label, "unknown"])));
	});

	it("E2 unknown: no certificate, and a refusal that is not about it", async () => {
		expect({
			noRows: await stateOf(good({ certificate: null, rows: [] })),
			listening: await stateOf(good({ certificate: null })),
			port: await stateOf(good({ refusal: { code: "net-port" } }))
		}).toEqual({ noRows: "unknown", listening: "unknown", port: "unknown" });
	});

	it("E2 closed: a port that is taken or an address that is missing is no certificate state, and open says it is closed", async () => {
		const rows = [row("waiting", "EADDRINUSE"), row("failed", "EADDRNOTAVAIL", null, "10.0.10.12"), row("waiting", null)];
		const { state, open } = await judge(good({ rows }));
		expect({ state, open }).toEqual({ state: "good", open: false });
	});

	it("E2 open: one row that listens is enough", async () => {
		const { state, open } = await judge(good({ rows: [row(), row("waiting", "EADDRINUSE", null, "10.0.10.12")] }));
		expect({ state, open }).toEqual({ state: "good", open: true });
	});

	it("E2 rows: while one row listens a net-certificate row says nothing", async () => {
		const { state, open } = await judge(good({ rows: [row(), bad("missing")] }));
		expect({ state, open }).toEqual({ state: "good", open: true });
	});

	it("E2 rows: a reason that isn't known is unreadable", async () => {
		const { state, weight } = await judge(good({ rows: [bad("other")] }));
		expect({ state, weight }).toEqual({ state: "unreadable", weight: "outage" });
	});

	it("E2 limits: ten names, each and the reason cut", async () => {
		const { values } = await judge(LARGE);
		const longName = (await judge(good({ name: "n".repeat(300) }))).values.name.length;
		expect({ names: values.names.length, more: values.more, longest: Math.max(...values.names.map((n) => n.length)), why: values.why.length, longName }).toEqual({ names: 10, more: 110, longest: 253, why: 200, longName: 253 });
	});

	it("E2 renewal: refused left out is not refused, and without a reason the code is told", async () => {
		const bare = cert();
		delete bare.refused;
		const coded = await judge(good({ certificate: cert({ refused: { code: "net-certificate", at: refusedCert.at } }) }));
		expect({ leftOut: await stateOf(good({ certificate: bare })), codeOnly: coded.values.why }).toEqual({ leftOut: "good", codeOnly: "net-certificate" });
	});

	it("E2 values: no other field of the certificate or of a row gets in", async () => {
		const extra = { path: "SECRET-path", key: "SECRET-key", fingerprint: "SECRET-print" };
		const certificate = cert({ ...extra, refused: { ...refusedCert, ...extra } });
		const result = await judge(good({ certificate, rows: [{ ...row(), ...extra }] }));
		expect({ keys: Object.keys(result).sort(), values: Object.keys(result.values).sort(), secret: JSON.stringify(result).includes("SECRET") }).toEqual({
			keys: ["open", "state", "values", "weight"],
			values: ["from", "more", "name", "names", "until", "why"],
			secret: false
		});
	});

	it("E2 frozen: the result and its values are frozen, and the inputs are left as they were", async () => {
		const input = deepFreeze(good({ certificate: cert({ names: ["zz.lan.example.com", NAME] }) }));
		const before = JSON.stringify(input);
		let seen;
		try {
			const result = await judge(input);
			seen = { result: Object.isFrozen(result), values: Object.isFrozen(result.values), names: Object.isFrozen(result.values.names), unchanged: JSON.stringify(input) === before };
		} catch (error) {
			seen = { threw: error.constructor.name };
		}
		expect(seen).toEqual({ result: true, values: true, names: true, unchanged: true });
	});

	it("E2 texts: every state has its texts, a message has no placeholder, and every placeholder has a value", async () => {
		const { server } = await loadJsonv(new URL("../i18n/en-us.jsonv", import.meta.url));
		const texts = server.finding.certificate;
		const states = Object.keys(SMALLEST).sort();
		const without = [];
		for (const [state, [input]] of Object.entries(SMALLEST)) {
			const { values } = await judge(input);
			for (const kind of ["page", "steps"]) {
				for (const [, name] of (texts[kind]?.[state] ?? "").matchAll(/\{([^}]*)\}/g)) if (values[name] === undefined) without.push(`${kind}.${state}: ${name}`);
			}
		}
		expect({
			page: Object.keys(texts.page).sort(),
			steps: Object.keys(texts.steps).sort(),
			message: Object.keys(texts.message).sort(),
			empty: ["page", "steps", "message"].flatMap((kind) => Object.entries(texts[kind]).filter(([, text]) => typeof text !== "string" || text === "").map(([state]) => `${kind}.${state}`)),
			placeholdersInMessages: Object.keys(texts.message).filter((state) => texts.message[state].includes("{")),
			without
		}).toEqual({ page: states, steps: [...WEIGHTED].sort(), message: [...WEIGHTED].sort(), empty: [], placeholdersInMessages: [], without: [] });
	});

	it("E2 texts: a certificate without names is told in a whole sentence", async () => {
		const { server } = await loadJsonv(new URL("../i18n/en-us.jsonv", import.meta.url));
		const { state, values } = await judge(good({ certificate: cert({ names: [], covers: false }) }));
		const page = server.finding.certificate.page[state].replace(/\{([^}]*)\}/g, (_, key) => String(values[key]));
		expect({ state, names: values.names, more: values.more, page }).toEqual({
			state: "name",
			names: [],
			more: 0,
			page: `The certificate for encrypted DNS isn't for ${NAME}. Devices that use ${NAME} refuse it.`
		});
	});

	it("E2 health: each weighted result keeps to health's limits", async () => {
		const inputs = [...Object.values(SMALLEST).map(([input]) => input), LARGE];
		const over = [];
		let weighted = 0;
		for (const input of inputs) {
			const { state, weight, values } = await judge(input);
			if (weight === null) continue;
			weighted++;
			const finding = { code: "server.certificate", subject: "dot", weight, since: new Date(NOW).toISOString(), reason: state, values };
			if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(finding.reason)) over.push(`${state}: reason`);
			if (finding.subject.length > 200) over.push(`${state}: subject`);
			if (Object.keys(values).length > 20) over.push(`${state}: too many values`);
			for (const [name, value] of Object.entries(values)) {
				const list = Array.isArray(value) ? value : [value];
				if (list.length > 50) over.push(`${state}: ${name} has ${list.length} entries`);
				if (list.some((one) => typeof one === "string" ? one.length > 500 : typeof one !== "number")) over.push(`${state}: ${name}`);
			}
		}
		// the eleven weighted states, and the large one, which is refused
		expect({ weighted, over }).toEqual({ weighted: 12, over: [] });
	});

	it("E2 sources: certificate.mjs and session.mjs import nothing", async () => {
		const imports = (file) => {
			const code = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
			return code.match(/^\s*import\b.*|\bimport\s*\(.*|\brequire\s*\(.*|^\s*export\s*(?:\*(?:\s*as\s+\w+)?|\{[^}]*\})\s*from\b.*/gm) ?? [];
		};
		expect({
			control: imports("../src/lib/engine/engine.mjs").length > 0,
			certificate: imports("../src/lib/certificate.mjs"),
			session: imports("../src/lib/engine/session.mjs")
		}).toEqual({ control: true, certificate: [], session: [] });
	});
});
